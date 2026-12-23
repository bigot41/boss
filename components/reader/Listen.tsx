"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "@/components/ui/AppLink";
import { create } from "zustand";
import { ArrowDown, ArrowUp, AudioLines, ChevronDown, Headphones, ListTree, LoaderCircle, MoreHorizontal, MousePointerClick, Pause, Play, RotateCcw, RotateCw, Sparkles, Square } from "lucide-react";
import { blockEl } from "@/lib/anchor";
import { blockText, type Article, type Block } from "@/lib/article";
import type { DocIndex } from "@/lib/doc";
import { useWear } from "@/components/ui/useInk";
import { useStore } from "@/lib/store";
import { paintedUrl } from "@/lib/covers";
import { isPainted } from "@/lib/library";
import { base64, native } from "@/lib/native";
import { isLoadingMore, partialPct, reconcile } from "@/lib/progressive";
import { createRemapContext, remapProgress } from "@/lib/reanchor";
import { bookKeys, clipKey, deleteEdgeClips, getClip, keepStorage, putClip, voiceKey } from "@/lib/audio-cache";
import { failText, isReading, step, type PlayerEvent, type Status } from "@/lib/player-state";
import { DriveStatus } from "@/components/ui/DriveStatus";
import { driveBook, driveGet, drivePut, driveWordsOf } from "@/lib/drive";
import { nextReset, onSmall, resetTime, spent, take } from "@/lib/allowance";
import { keyHeaders, useOwnKey } from "@/lib/own-key";
import { AUDIOBOOK_VOICE, DEFAULT_VOICE, EDGE_VOICES, FISH_MAX_CHARS, FISH_VOICES, HEYGEN_MAX_CHARS, HEYGEN_VOICES, TTS_MAX_CHARS, type VoiceChoice } from "@/lib/voice";
import { barBtn } from "@/components/ui/Popover";
import { estimateStarts, decodeStarts, speechUnits, tokens, wordAt, type Tok } from "@/lib/words";
import { alignByPauses, loudness } from "@/lib/align";
import { chapterStopIndex, nextChapterAnchor, sleepTimer } from "@/lib/sleep-timer";
import { useReader } from "./context";
import { bindFollow, followFrame, followStart, followStop, following, pointAt, returnToReading, showWord, useFollow } from "./follow";
import { SleepTimerButton } from "./SleepTimer";
import { RATE_MAX, RATE_MIN, snapRate, SpeedButton } from "./SpeedSheet";

/**
 * Read aloud. The text is spoken a passage at a time from where you are, each
 * clip fetched a little ahead of the voice, and the paragraph being read is
 * marked like the keyboard cursor so the eye can follow along.
 */

type ListenState = { status: Status; block: string | null; off?: number; rate: number; error?: string; voice: VoiceChoice; note?: string; /** The device voice is standing in for the chosen one. */ device?: boolean; ready?: number; local?: number; total?: number; recBook?: string; recEnd?: boolean };

const RATE_KEY = "gloss:listen-rate";

const VOICE_KEY = "gloss:voice";
/** The saved speed (the one source of truth is the store; this only seeds it and mirrors changes). */
function savedRate(): number {
  try {
    const raw = localStorage.getItem(RATE_KEY);
    if (raw === null || raw.trim() === "") return 1;
    const n = Number(raw);
    if (!Number.isFinite(n)) return 1;
    const r = Math.round(n * 10) / 10;
    if (r >= RATE_MIN && r <= RATE_MAX) return r;
  } catch {}
  return 1;
}
export const useListen = create<ListenState>(() => ({ status: "idle", block: null, rate: typeof window === "undefined" ? 1 : savedRate(), voice: DEFAULT_VOICE }));
/** A media element drops back to its default rate whenever its source is set or loaded: push the chosen rate onto it again. */
/** The only way the status changes (lib/player-state.ts). Returns false when the event meant nothing here. */
function say(event: PlayerEvent, more: Partial<ListenState> = {}): boolean {
  const status = step(useListen.getState().status, event);
  if (!status) return false;
  useListen.setState({ ...(event === "fail" ? {} : { error: undefined }), ...more, status });
  return true;
}
function fail(err: unknown) {
  say("fail", { error: failText(err, navigator.onLine) });
  if (!speech) audio?.pause();
}
/** The browser won't start sound without a tap (a page opened from a link). */
function blocked(err: unknown): boolean {
  return err instanceof DOMException && err.name === "NotAllowedError" && say("pause", { note: "Tap play to start." });
}

function applyRate() {
  if (!audio) return;
  const r = useListen.getState().rate;
  audio.defaultPlaybackRate = r;
  if (audio.playbackRate !== r) audio.playbackRate = r;
}

/** Local add-on: one voice per book (its saved audio is in that voice); new books start with the last voice picked. */
const BOOK_VOICE_KEY = "gloss:book-voice";
const isVoice = (v: VoiceChoice | null | undefined): v is VoiceChoice => !!v && (v.engine === "audiobook" || v.engine === "edge" || v.engine === "fish" || v.engine === "heygen" || v.engine === "browser");
function bookVoices(): Record<string, VoiceChoice> {
  try {
    return JSON.parse(localStorage.getItem(BOOK_VOICE_KEY) ?? "{}");
  } catch {
    return {};
  }
}

/** The voice a book reads in: the one picked for it (synced with the library), else the last one picked. */
export function voiceFor(book?: string): VoiceChoice {
  const synced = book ? useStore.getState().library.find((x) => x.id === book)?.listen?.voice : undefined;
  if (isVoice(synced)) return synced;
  try {
    const own = book ? bookVoices()[book] : undefined;
    if (isVoice(own)) return own;
    const v = JSON.parse(localStorage.getItem(VOICE_KEY) ?? "null") as VoiceChoice | null;
    if (isVoice(v)) return v;
  } catch {}
  return DEFAULT_VOICE;
}

function loadVoice(book?: string) {
  useListen.setState({ voice: voiceFor(book) });
}

/** Put a book on the Listen shelf (synced), in this voice. */
export function markListen(book: string, voice: VoiceChoice) {
  const st = useStore.getState();
  if (st.library.some((x) => x.id === book)) st.shelve(book, { listen: { voice, at: Date.now() } });
}

/** Local add-on: pick a voice for this book; the reading carries on from the paragraph it was on. */
export function chooseVoice(v: VoiceChoice, ix: DocIndex) {
  try {
    localStorage.setItem(VOICE_KEY, JSON.stringify(v));
    localStorage.setItem(BOOK_VOICE_KEY, JSON.stringify({ ...bookVoices(), [ix.article.id]: v }));
  } catch {}
  useListen.setState({ voice: v, note: undefined });
  markListen(ix.article.id, v);
  const { block, status } = useListen.getState();
  stopRecorder();
  if (status !== "idle") startListening(ix, block);
}

/** Paragraphs are split at sentence ends; the very first clip is short, so the voice starts quickly. */
function chunks(text: string, first: boolean, max = TTS_MAX_CHARS): string[] {
  const sentences = text.match(/[^.!?]+[.!?]+["'”’)\]]*\s*|[^.!?]+$/g) ?? [text];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    const limit = first && out.length === 0 ? 220 : max;
    if (cur && (cur + s).length > limit) {
      out.push(cur.trim());
      cur = "";
    }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  const split: string[] = [];
  for (const c of out) {
    if (c.length <= max) split.push(c);
    else for (let o = 0; o < c.length; o += max) split.push(c.slice(o, o + max));
  }
  return split;
}

const SPOKEN = new Set<Block["type"]>(["p", "h2", "h3", "quote", "li", "note"]);

/** A few hundred milliseconds of silence, played inside the click so phones let the voice play later. */
function silence(): string {
  const n = 800;
  const b = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o: number, s: string) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  b.setUint32(4, 36 + n * 2, true);
  str(8, "WAVEfmt ");
  b.setUint32(16, 16, true);
  b.setUint16(20, 1, true);
  b.setUint16(22, 1, true);
  b.setUint32(24, 8000, true);
  b.setUint32(28, 16000, true);
  b.setUint16(32, 2, true);
  b.setUint16(34, 16, true);
  str(36, "data");
  b.setUint32(40, n * 2, true);
  let bin = "";
  new Uint8Array(b.buffer).forEach((x) => (bin += String.fromCharCode(x)));
  return `data:audio/wav;base64,${btoa(bin)}`;
}

/* ---------------- the engine: one voice at a time ---------------- */

/**
 * Local add-on: every clip is recorded once and saved on this device (lib/audio-cache.ts).
 * A recorder works ahead of the voice, a few clips at a time, through to the end of the book.
 * Where the browser allows it (MP3 voices), the clips are joined into one continuous track
 * (MediaSource), so a locked phone has minutes of audio queued instead of a gap per clip.
 */

type Span = { block: string; off: number; start: number; end: number };
type Item = { block: string; off: number; text: string; key: string; voice: VoiceChoice; spans?: Span[]; chapterBoundary?: "h2" | "h3" };
let items: Item[] = [];
let idx = 0;
let session = 0;
let audio: HTMLAudioElement | null = null;
/** Local add-on: the browser's own voice (speechSynthesis) reads instead. Free, on every OS. */
let speech = false;
/** One continuous track (MediaSource) instead of one clip at a time. */
let mse = false;
let bookId = "";
let vkey = "";
const urls = new Map<number, string>();
/** Where clip i sits: its block and character offset in it. */
const at = (i: number) => ({ block: items[i].block, off: items[i].off });
/** Map a character offset inside a clip's text back to its block and offset in that block. */
function locate(it: Item, pos: number): { block: string; off: number } {
  const spans = it.spans;
  if (!spans) return { block: it.block, off: it.off + pos };
  let lo = 0;
  let hi = spans.length - 1;
  let hit = spans[0];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].start <= pos) {
      hit = spans[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return { block: hit.block, off: hit.off + Math.max(0, Math.min(pos - hit.start, hit.end - hit.start)) };
}

/** The sentence around a point in a clip's text, kept inside that point's paragraph. */
function sentenceIn(it: Item, pos: number): [number, number] {
  let a = 0;
  let b = it.text.length;
  for (const sp of it.spans ?? []) {
    if (sp.start <= pos) [a, b] = [sp.start, sp.end];
    else break;
  }
  const re = /[.!?]["'”’)\]]*\s+/g;
  re.lastIndex = a;
  let start = a;
  let end = b;
  for (let m = re.exec(it.text); m && m.index < b; m = re.exec(it.text)) {
    const e = m.index + m[0].length;
    if (e <= pos) start = e;
    else {
      end = Math.min(b, m.index + m[0].trimEnd().length);
      break;
    }
  }
  return [start, Math.max(start + 1, end)];
}

/** The server voice can't read for us right now: carry on with the device's own voice. */
class Fallback extends Error {}
/** OpenRouter's free-voice cap for the day is used up: no point asking again until it resets. */
class DailyCap extends Fallback {}
/** The free voice failed this one clip (busy, 5xx): the playing clip falls back, a clip ahead is tried again later. */
class VoiceDown extends Fallback {}
/** A clip whose audio is still arriving: the pieces so far, and who to wake as each new one lands. */
type Live = { chunks: Uint8Array[]; subs: Set<() => void> };
const live = new Map<string, Live>();
const liveWaiters = new Map<string, Set<() => void>>();
/** Resolves when a clip's audio starts arriving (at once if it already has). */
function whenLive(key: string): { ready: Promise<void>; cancel: () => void } {
  let fire = () => {};
  const ready = new Promise<void>((r) => (fire = r));
  if (live.has(key)) {
    fire();
    return { ready, cancel: () => {} };
  }
  const set = liveWaiters.get(key) ?? new Set();
  set.add(fire);
  liveWaiters.set(key, set);
  return { ready, cancel: () => set.delete(fire) };
}
/** Read an answer's MP3 as it arrives (so the player can start on the first pieces); the whole clip at the end. */
async function readLive(key: string, r: Response): Promise<Blob> {
  const type = r.headers.get("content-type") ?? "";
  if (!r.body || !type.startsWith("audio/mpeg")) return r.blob();
  const L: Live = { chunks: [], subs: new Set() };
  live.set(key, L);
  liveWaiters.get(key)?.forEach((f) => f());
  liveWaiters.delete(key);
  const reader = r.body.getReader();
  try {
    for (;;) {
      let timer = 0;
      const step = await Promise.race([
        reader.read(),
        new Promise<never>((_, no) => (timer = window.setTimeout(() => no(new Error("The voice stopped sending audio.")), 30_000))),
      ]).finally(() => clearTimeout(timer));
      if (step.done) break;
      L.chunks.push(step.value);
      L.subs.forEach((f) => f());
    }
  } catch (e) {
    void reader.cancel().catch(() => {});
    throw e;
  } finally {
    live.delete(key);
    L.subs.forEach((f) => f());
  }
  return new Blob(L.chunks as BlobPart[], { type: "audio/mpeg" });
}
/** Clips ahead that failed, by key: how many times, so a broken one isn't asked for forever. */
const retried = new Map<string, number>();
let capUntil = 0;
let capMsg = "";
useOwnKey.subscribe(() => void (capUntil = 0));

/* ----- the recorder ----- */

const PARALLEL = 3;
/** Fish clips are ~4 min each and take 30-90 s to make: two at a time is still far ahead of the voice, and three slowed each other past the server's limit. */
const FISH_PARALLEL = 2;
/** OpenRouter's free voices allow about 20 requests a minute. */
const PER_MIN = 18;
const sent: number[] = [];
const pending = new Map<string, Promise<Blob>>();
/** In-memory cache for streamed-only voices (Edge Neural): never saved to IndexedDB or Drive. */
const memClips = new Map<string, Blob>();
const saved = new Set<string>();
/** Clips already in Google Drive (recorded on any device): key → file id. */
const inDrive = new Map<string, string>();
/** The device and Drive lists for this book: local playback checks IndexedDB directly without waiting on Drive. */
let localListing: Promise<void> = Promise.resolve();
let driveListing: Promise<void> = Promise.resolve();
let driveDone = false;
let backfillTimer = 0;
let countTimer = 0;
/** Uploads of older clips per session, so a big backlog doesn't eat mobile data in one go. */
const BACKFILL_MAX = 50;
let rec: AbortController | null = null;
let recFor = "";
let recList: Item[] = [];
let recNext = 0;
let inflight = 0;
let recGen = 0;
/** Set when the free voice turned us away: the player switches to the device voice. */
let fellBack: string | null = null;
/** With the reader's own paid key, record only this far ahead. */
/** With Fish packed clips (~4 min each), 8 ahead is ~30 min queued; HeyGen keeps 40 (the shelf's Download goes to the end). */
const FISH_AHEAD = 8;
const FREE_AHEAD = 40;
/** On a free key of the reader's own (50 requests a day) a clip is only recorded when it is about to be heard. */
const SMALL_AHEAD = 3;
let small = false;
/** Streamed-only voices (Edge): keep only a few clips ahead in RAM. */
const EDGE_AHEAD = 4;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchTimeout(url: string, init: RequestInit, ms: number): Promise<Response> {
  const ctrl = new AbortController();
  const outer = init.signal;
  if (outer?.aborted) throw new DOMException("Aborted", "AbortError");
  const onAbort = () => ctrl.abort();
  outer?.addEventListener("abort", onAbort, { once: true });
  const t = window.setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...keyHeaders(url) }, signal: ctrl.signal });
  } catch (e) {
    if (!outer?.aborted && ctrl.signal.aborted) throw new Error("The voice took too long to answer.");
    throw e;
  } finally {
    clearTimeout(t);
    outer?.removeEventListener("abort", onAbort);
  }
}

async function slot(signal?: AbortSignal) {
  for (;;) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const now = Date.now();
    while (sent.length && now - sent[0] > 60_000) sent.shift();
    if (sent.length < PER_MIN) {
      sent.push(now);
      return;
    }
    await wait(60_000 - (now - sent[0]) + 50);
  }
}

/** A clip's audio: saved on this device, or recorded now (and saved). */
function ensure(it: Item): Promise<Blob> {
  const had = pending.get(it.key);
  if (had) return had;
  const signal = rec?.signal;
  const { voice } = it;
  const book = bookId;
  const keep = async (blob: Blob, words?: number[]) => {
    if (await putClip({ key: it.key, book, voice: vkey, blob, at: Date.now(), ...(words ? { words } : {}) })) {
      saved.add(it.key);
      countReady();
    }
  };
  const p = (async () => {
    const isEdge = voice.engine === "edge";
    if (isEdge) {
      const mem = memClips.get(it.key);
      if (mem) return mem;
    } else {
      const hit = await getClip(it.key);
      if (hit) {
        if (hit.words?.length === tokens(it.text).length) wordTimes.set(it.key, hit.words.map((h) => h / 100));
        saved.add(it.key);
        return hit.blob;
      }
      // Not on this device: wait briefly for the Drive list so we don't re-record a clip already in Drive.
      await Promise.race([driveListing, wait(12_000)]);
      const fid = inDrive.get(it.key);
      if (fid) {
        const b = await driveGet(fid);
        if (b && b.size >= 1000) {
          const dw = driveWordsOf(it.key);
          const exact = dw && dw.length === tokens(it.text).length ? dw : undefined;
          if (exact) wordTimes.set(it.key, exact.map((h) => h / 100));
          await keep(b, exact);
          return b;
        }
      }
    }
    if (voice.engine === "audiobook") {
      // Passage wasn't in the synced audiobook (e.g. a skipped heading or not uploaded yet): read this one with Edge Neural without overwriting the audiobook key.
      const r = await fetchTimeout(
        "/api/speak",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: it.text, engine: "edge", voice: EDGE_VOICES[0].id }),
          signal,
        },
        25_000,
      ).catch(() => null);
      if (r?.ok) {
        const blob = await r.blob();
        if ((r.headers.get("content-type") ?? "").startsWith("audio/") && blob.size >= 1000) {
          const words = decodeStarts(r.headers.get("x-word-starts"));
          if (words && words.length === tokens(it.text).length) wordTimes.set(it.key, words.map((h) => h / 100));
          return blob;
        }
      }
      throw new Fallback("This passage isn't in your synced audiobook.");
    }
    const isOpenRouter = voice.engine === "fish" || voice.engine === "heygen";
    if (isOpenRouter && capUntil > Date.now()) throw new DailyCap(capMsg);
    for (let tries = 0; ; tries++) {
      if (isOpenRouter) {
        await slot(signal);
        // These voices use the reader's own requests, a clip each: they stop before the questions run out.
        if (!(await take())) {
          capUntil = nextReset();
          capMsg = `Today's free requests are used up until ${resetTime(capUntil)}. The Edge voices don't use any.`;
          throw new DailyCap(capMsg);
        }
      }
      const r = await fetchTimeout(
        "/api/speak",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: it.text, engine: voice.engine, voice: voice.id }),
          signal,
        },
        // Fish makes a ~4 min clip in 30-45 s; the server may run 300 s (maxDuration). 120 s saves a slow clip but caps a hung one.
        voice.engine === "fish" ? 120_000 : 25_000,
      );
      if (r.ok) {
        const blob = await readLive(it.key, r);
        if (!(r.headers.get("content-type") ?? "").startsWith("audio/") || blob.size < 1000) throw new Error("The voice sent back no audio.");
        // The voice's own word times (when it gave them) travel in a header; kept with the clip for the read-along.
        const words = decodeStarts(r.headers.get("x-word-starts"));
        const exact = words && words.length === tokens(it.text).length ? words : undefined;
        if (exact) wordTimes.set(it.key, exact.map((h) => h / 100));
        if (isEdge) {
          memClips.set(it.key, blob);
          if (memClips.size > 16) memClips.delete(memClips.keys().next().value!);
        } else {
          await keep(blob, exact);
          if (!inDrive.has(it.key)) void drivePut(it.key, book, blob, exact).then((id) => id && inDrive.set(it.key, id));
        }
        return blob;
      }
      const j = (await r.json().catch(() => ({}))) as { error?: string; code?: string; resetAt?: number; signIn?: boolean };
      if (j.code === "daily") {
        spent();
        const at = j.resetAt;
        capUntil = at && at > Date.now() ? at : (Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000;
        capMsg = j.error ?? "Today's free voice limit is used up.";
        throw new DailyCap(capMsg);
      }
      if (j.code === "resting" || j.code === "bad_key") throw new Fallback(`${j.error} This device is reading for now.`);
      if (j.code === "need_key") throw new Fallback(`${j.signIn ? "Sign in for the recorded voices." : (j.error ?? "Sign in for the free voices.")} This device is reading for now.`);
      // Busy or too fast: wait once and try again before giving up on the free voice.
      if (r.status === 429 && tries < 1) {
        await wait(15_000);
        continue;
      }
      if (j.code === "busy") throw new VoiceDown("The free voice is busy, so this device is reading.");
      // The voice itself failed (the server already tried both Fish models): read with this device instead.
      if (r.status >= 500) throw new VoiceDown("The free voice is not answering, so this device is reading.");
      throw new Error(j.error ?? "The voice did not answer.");
    }
  })();
  pending.set(it.key, p);
  const drop = () => pending.get(it.key) === p && pending.delete(it.key);
  p.then(drop, drop);
  return p;
}

function countReadyNow() {
  clearTimeout(countTimer);
  countTimer = 0;
  if (!recList.length) return;
  const recBook = recFor.split("|")[0];
  let n = 0;
  let local = 0;
  for (const it of recList) {
    if (saved.has(it.key)) local++;
    if (saved.has(it.key) || inDrive.has(it.key)) n++;
  }
  useListen.setState({ ready: n, local, total: recList.length, recBook });
}

function countReady() {
  if (!countTimer) countTimer = window.setTimeout(countReadyNow, 500);
}

function pump() {
  // The word times only matter near the voice: drop the rest so they don't pile up over a whole book.
  if (wordTimes.size > AHEAD * 2 + 12) {
    const near = new Set(items.slice(Math.max(0, idx - 5), idx + AHEAD + 6).map((x) => x.key));
    for (const k of wordTimes.keys()) if (!near.has(k)) wordTimes.delete(k);
  }
  if (pauseTimes.size > AHEAD * 2 + 12) {
    const near = new Set(items.slice(Math.max(0, idx - 5), idx + AHEAD + 6).map((x) => x.key));
    for (const k of pauseTimes.keys())
      if (!near.has(k)) {
        pauseTimes.delete(k);
        heardSoFar.delete(k);
      }
  }
  const isAudioBook = recList[0]?.voice.engine === "audiobook";
  if (isAudioBook && !driveDone) return;
  const isEdgeRec = recList[0]?.voice.engine === "edge";
  const isFishRec = recList[0]?.voice.engine === "fish";
  const ahead = isEdgeRec ? EDGE_AHEAD : recList === items && !shelfRec ? (small ? SMALL_AHEAD : isFishRec ? FISH_AHEAD : FREE_AHEAD) : 0;
  // The last clip of a book still loading is not recorded: its words will change.
  const cap = recList === items ? playable() : recList.length;
  const end = ahead ? Math.min(cap, (recList === items ? idx : 0) + ahead) : cap;
  const par = isFishRec ? FISH_PARALLEL : PARALLEL;
  while (rec && inflight < par && recNext < end) {
    const ri = recNext++;
    const it = recList[ri];
    if (saved.has(it.key) || memClips.has(it.key) || pending.has(it.key)) continue;
    if (it.voice.engine === "audiobook" && !inDrive.has(it.key)) continue;
    inflight++;
    const g = recGen;
    ensure(it)
      .catch((e) => {
        // One clip ahead failed (or took too long): keep recording the rest and try this one again in a minute.
        const once = e instanceof VoiceDown || (e instanceof Error && !(e instanceof Fallback) && e.name !== "AbortError");
        if (once && g === recGen) {
          const n = (retried.get(it.key) ?? 0) + 1;
          retried.set(it.key, n);
          if (n <= 2) {
            const list = recList;
            window.setTimeout(() => {
              if (g !== recGen || recList !== list || !rec) return;
              recNext = Math.min(recNext, ri);
              pump();
            }, 60_000);
          }
          return;
        }
        if (e instanceof Fallback && g === recGen) {
          fellBack = e.message;
          stopRecorder();
        }
      })
      .finally(() => {
        inflight--;
        pump();
      });
  }
  // Reached the end: anything still missing failed (the shelf offers to try again).
  if (driveDone && rec && inflight === 0 && recNext >= recList.length && recList.length && !useListen.getState().recEnd) {
    countReadyNow();
    useListen.setState({ recEnd: true });
  }
}

/** Record from this list onward, to the end of the book. Clips already saved are skipped. */
async function startRecorder(list: Item[], before?: () => Promise<void>) {
  const id = `${bookId}|${vkey}`;
  const gen = ++recGen;
  fellBack = null;
  // Careful until OpenRouter has said how large this reader's day is.
  small = Boolean(useOwnKey.getState().key);
  if (small)
    void onSmall().then((v) => {
      if (gen !== recGen) return;
      small = v;
      pump();
    });
  if (recFor !== id) {
    stopRecorder();
    recFor = id;
    rec = new AbortController();
    saved.clear();
    inDrive.clear();
    driveDone = false;
    const book = bookId;
    localListing = bookKeys(book).then((keys) => {
      if (recFor !== id) return;
      for (const k of keys) saved.add(k);
    });
    driveListing = driveBook(book)
      .catch(() => null)
      .then((remote) => {
        if (recFor !== id) return;
        driveDone = true;
        if (!remote) {
          pump();
          return; // Drive unreadable: don't backfill, or it would upload copies
        }
        for (const [k, f] of remote) inDrive.set(k, f);
        countReady();
        pump();
        clearTimeout(backfillTimer);
        backfillTimer = window.setTimeout(() => {
          if (recFor === id) void backfill(id, book);
        }, 3000);
      });
    await localListing;
    keepStorage();
    if (gen !== recGen) return;
  }
  if (before) {
    await before();
    if (gen !== recGen) return;
  }
  rec ??= new AbortController();
  recList = list;
  recNext = 0;
  useListen.setState({ recEnd: false });
  countReadyNow();
  pump();
}

/** Clips saved on this device before Drive was connected (or while offline): copy them up, one at a time. */
async function backfill(id: string, book: string) {
  if ((navigator as unknown as { connection?: { saveData?: boolean } }).connection?.saveData) return;
  let n = 0;
  for (const k of [...saved]) {
    if (recFor !== id || n >= BACKFILL_MAX) return;
    if (k.includes("|edge:") || inDrive.has(k)) continue;
    const c = await getClip(k);
    if (!c || c.book !== book) continue;
    const f = await drivePut(k, book, c.blob, c.words);
    if (!f) return; // no Drive, or it failed: try again next time
    inDrive.set(k, f);
    n++;
  }
}

function stopRecorder() {
  rec?.abort();
  rec = null;
  recFor = "";
  recList = [];
  recNext = 0;
  driveDone = false;
  clearTimeout(backfillTimer);
  backfillTimer = 0;
  clearTimeout(countTimer);
  countTimer = 0;
  pending.clear();
  memClips.clear();
  shelfRec = false;
  useListen.setState({ ready: undefined, local: undefined, total: undefined, recBook: undefined, recEnd: undefined });
}

/* ----- one continuous track ----- */

let ms: MediaSource | null = null;
let sb: SourceBuffer | null = null;
let msUrl = "";
/** Where each fed clip ends on the track. */
let ends: number[] = [];
let fed = 0;
let feeding = false;
/** Clips joined ahead of the voice (about 75 s each). */
const AHEAD = 8;

type MSCtor = typeof MediaSource;
/** iPhone Safari (17.1+) only has ManagedMediaSource. */
const MS = (): MSCtor | undefined => (typeof window === "undefined" ? undefined : ((window as unknown as { ManagedMediaSource?: MSCtor }).ManagedMediaSource ?? window.MediaSource));
const canMse = () => !!MS()?.isTypeSupported("audio/mpeg");

function sbDo(fn: (b: SourceBuffer) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const b = sb;
    if (!b) return reject(new Error("closed"));
    let timer = 0;
    const cleanup = () => {
      clearTimeout(timer);
      b.removeEventListener("updateend", done);
      b.removeEventListener("error", bad);
      b.removeEventListener("abort", aborted);
    };
    const done = () => {
      cleanup();
      resolve();
    };
    const bad = () => {
      cleanup();
      reject(new Error("The audio could not be joined."));
    };
    const aborted = () => {
      cleanup();
      reject(new Error("closed"));
    };
    const runOp = () => {
      if (b !== sb) return reject(new Error("closed"));
      b.addEventListener("updateend", done);
      b.addEventListener("error", bad);
      b.addEventListener("abort", aborted);
      timer = window.setTimeout(() => {
        cleanup();
        reject(new Error("The audio buffer stalled."));
      }, 10_000);
      try {
        fn(b);
      } catch (e) {
        cleanup();
        reject(e);
      }
    };
    if (b.updating) {
      let waitTimer = 0;
      const clearWait = () => {
        clearTimeout(waitTimer);
        b.removeEventListener("updateend", after);
        b.removeEventListener("error", badWait);
        b.removeEventListener("abort", abortWait);
      };
      const after = () => {
        clearWait();
        runOp();
      };
      const badWait = () => {
        clearWait();
        reject(new Error("The audio could not be joined."));
      };
      const abortWait = () => {
        clearWait();
        reject(new Error("closed"));
      };
      b.addEventListener("updateend", after);
      b.addEventListener("error", badWait);
      b.addEventListener("abort", abortWait);
      waitTimer = window.setTimeout(() => {
        clearWait();
        reject(new Error("The audio buffer stalled."));
      }, 5_000);
    } else {
      runOp();
    }
  });
}

/** A passage the track could not be given: the device voice reads it once the track reaches it. */
let gap: { i: number; why: string } | null = null;

/** The clip being played while its audio still arrives (-1: none); its end on the track is an estimate until then. */
let liveIx = -1;
/** Seconds of speech per character, learned per voice from whole clips (Fish: ~190 s for 3,079 chars). */
const SPEECH_RATE_KEY = "gloss:speech-rate";
function rateOf(voiceId: string): number {
  try {
    const r = Number((JSON.parse(localStorage.getItem(SPEECH_RATE_KEY) ?? "{}") as Record<string, number>)[voiceId]);
    if (r > 0.02 && r < 0.2) return r;
  } catch {}
  return 0.062;
}
function learnRate(it: Item, secs: number) {
  if (!(secs > 20) || it.text.length < 500) return;
  try {
    const all = JSON.parse(localStorage.getItem(SPEECH_RATE_KEY) ?? "{}") as Record<string, number>;
    const r = secs / it.text.length;
    const old = all[it.voice.id];
    all[it.voice.id] = old > 0 ? old * 0.7 + r * 0.3 : r;
    localStorage.setItem(SPEECH_RATE_KEY, JSON.stringify(all));
  } catch {}
}
function joinBytes(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0];
  let n = 0;
  for (const x of parts) n += x.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const x of parts) {
    out.set(x, o);
    o += x.length;
  }
  return out;
}
/** Append to the track, waiting a little while the page's audio buffer is full. */
async function appendSome(buf: Uint8Array, s: number): Promise<boolean> {
  for (let tries = 0; tries < 30; tries++) {
    if (s !== session || !sb || !audio) return false;
    const b = sb.buffered;
    if (b.length && audio.currentTime - b.start(0) > 120) await sbDo((x) => x.remove(0, audio!.currentTime - 60));
    try {
      await sbDo((x) => x.appendBuffer(buf as BufferSource));
      return true;
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "QuotaExceededError")) throw e;
      await wait(3000);
    }
  }
  throw new Error("The audio could not be joined.");
}

/**
 * Play a clip while it is still being made: each piece of MP3 goes on the track as it arrives, so the voice
 * starts in about a second instead of after the whole ~35 s recording. "failed": the clip broke part way (its
 * pieces are taken off the track again); "stop": the session ended.
 */
async function streamClip(it: Item, L: Live, p: Promise<Blob>, s: number): Promise<"done" | "failed" | "stop"> {
  if (!sb || !audio) return "stop";
  const k = fed;
  const startT = sb.buffered.length ? sb.buffered.end(sb.buffered.length - 1) : 0;
  const est = it.text.length * rateOf(it.voice.id);
  liveIx = k;
  ends[k] = startT + est;
  let dirty = true;
  let wake: (() => void) | null = null;
  const poke = () => {
    dirty = true;
    wake?.();
  };
  let settled = false;
  let failed = false;
  p.then(
    () => {},
    () => (failed = true),
  ).finally(() => {
    settled = true;
    poke();
  });
  L.subs.add(poke);
  let pos = 0;
  let seeked = false;
  let alignedAt = 0;
  try {
    for (;;) {
      if (s !== session || !sb || !audio) return "stop";
      if (pos < L.chunks.length) {
        const buf = joinBytes(L.chunks.slice(pos));
        pos = L.chunks.length;
        if (!(await appendSome(buf, s))) return "stop";
        if (performance.now() - alignedAt > 4000) {
          alignedAt = performance.now();
          void alignSoFar(it, joinBytes(L.chunks.slice(0, pos)));
        }
        if (k === 0 && !seeked) {
          seeked = true;
          if (seekWord !== null && ms && ms.readyState === "open" && !sb.updating) {
            // The word to start on lies ahead of the audio so far: give the track room, then wait there for it.
            try {
              if (!(ms.duration >= startT + est)) ms.duration = startT + est * 1.1;
            } catch {}
            seekToWord(it, est, false);
          }
        }
        continue;
      }
      if (settled) break;
      dirty = false;
      await new Promise<void>((r) => {
        wake = r;
        if (dirty) r();
      });
      wake = null;
    }
    if (failed || s !== session || !sb) {
      if (s === session && sb) {
        await sbDo((x) => x.remove(startT, Infinity)).catch(() => {});
        if (sb && !sb.updating) sb.timestampOffset = startT;
      }
      delete ends[k];
      return s === session ? "failed" : "stop";
    }
    ends[k] = sb.buffered.length ? sb.buffered.end(sb.buffered.length - 1) : startT + est;
    learnRate(it, ends[k] - startT);
    return "done";
  } finally {
    L.subs.delete(poke);
    if (liveIx === k) liveIx = -1;
  }
}

/** The word to start the first clip on (a resume mid-paragraph); used once the clip's length is known. */
let seekWord: number | null = null;
/** Characters into an unrecorded first clip past which we record from the saved sentence instead (~4 s of waiting). */
const CUT_MIN = 300;
/** Settles once we know whether the first clip is the whole one or starts at the saved sentence. */
let firstPick: Promise<void> = Promise.resolve();
/** The first clip from the sentence around `pos` on: its own text, spans and cache key. */
function cutFrom(it: Item, pos: number): Item | null {
  const from = sentenceIn(it, pos)[0];
  const text = it.text.slice(from).trimEnd();
  if (from <= 0 || text.length < 20) return null;
  const spans = (it.spans ?? [{ block: it.block, off: it.off, start: 0, end: it.text.length }])
    .filter((sp) => sp.end > from)
    .map((sp) => ({ block: sp.block, off: sp.off + Math.max(0, from - sp.start), start: Math.max(0, sp.start - from), end: sp.end - from }));
  if (!spans.length) return null;
  return { ...it, block: spans[0].block, off: spans[0].off, text, spans, key: clipKey(bookId, vkey, text) };
}

function seekToWord(it: Item, span: number, real: boolean) {
  if (seekWord === null || !audio) return;
  const wi = seekWord;
  seekWord = null;
  // Start on the sentence that word is in, so the voice doesn't begin mid-sentence.
  const toks = tokens(it.text);
  const from = toks[wi] ? sentenceIn(it, toks[wi].s)[0] : 0;
  const si = Math.max(0, toks.findIndex((k) => k.s >= from));
  const t = timelineFor(it, span, real)?.starts[si];
  if (!(t && t > 0.05 && t < span)) return;
  const a = audio;
  // Before the track has its first frame the browser drops a seek (it played from the clip's start): wait for it.
  if (a.readyState >= 1) a.currentTime = t;
  else a.addEventListener("loadedmetadata", () => audio === a && (a.currentTime = t), { once: true });
}

let mseWatch = 0;
let mseStall = { t: -1, at: 0, recCount: 0 };

function startTrack(s: number) {
  if (!audio) return;
  ms = new (MS()!)();
  audio.disableRemotePlayback = true;
  ends = [];
  fed = 0;
  feeding = false;
  msUrl = URL.createObjectURL(ms);
  audio.src = msUrl;
  // Inside the click: the track starts as soon as the first clip lands.
  audio.play().catch((e) => void (s === session && blocked(e)));
  ms.addEventListener(
    "sourceopen",
    () => {
      if (s !== session || !ms) return;
      sb = ms.addSourceBuffer("audio/mpeg");
      sb.mode = "sequence";
      void feed(s);
    },
    { once: true },
  );
  clearInterval(mseWatch);
  mseStall = { t: -1, at: Date.now(), recCount: 0 };
  mseWatch = window.setInterval(() => {
    if (s !== session || !mse || !audio) return;
    const st = useListen.getState().status;
    if (audio.paused || !isReading(st) || liveIx >= 0 || waitingForRest()) {
      mseStall.at = Date.now();
      return;
    }
    const curT = audio.currentTime;
    if (Math.abs(curT - mseStall.t) > 0.05) {
      mseStall.t = curT;
      mseStall.at = Date.now();
      mseStall.recCount = 0;
      return;
    }
    const stuckMs = Date.now() - mseStall.at;
    if (stuckMs > 4000) {
      const b = audio.buffered;
      for (let i = 0; i < b.length; i++) {
        if (b.start(i) > curT && b.start(i) - curT < 1.5) {
          audio.currentTime = b.start(i) + 0.02;
          break;
        }
      }
      if (!feeding) void feed(s);
    }
    // Restarted twice and still silent, with nothing on its way: say so, rather than spin for ever.
    if (stuckMs > 15_000 && mseStall.recCount >= 2 && !pending.has(items[idx]?.key ?? "")) return fail("The voice didn't answer.");
    if (stuckMs > 15_000 && curIx && mseStall.recCount < 2) {
      const nextCount = mseStall.recCount + 1;
      const it = items[idx];
      if (!it) return;
      const loc = wordPos ?? it;
      startListening(curIx, loc.block, undefined, loc.off);
      mseStall.recCount = nextCount;
    }
  }, 3000);
}

/**
 * How much audio to queue in the track past the clip playing. Chrome caps a page's audio buffer (about 12 MB)
 * and, once it is full, quietly drops what lies behind the voice: "back 10 s" then had nowhere to go (it
 * stopped at the word being said). Eight clips ahead used to fit; 3600-character clips (~4 min each) do not.
 * So: the clip playing, the next one, and further ones only while under this many seconds are queued.
 */
const MSE_AHEAD_SEC = 150;
function secondsAhead() {
  const b = sb?.buffered;
  return b && b.length && audio ? b.end(b.length - 1) - audio.currentTime : 0;
}

async function feed(s: number) {
  if (feeding || gap) return;
  feeding = true;
  try {
    while (s === session && sb && ms?.readyState === "open" && fed < playable() && fed - idx < AHEAD && (fed <= idx + 1 || secondsAhead() < MSE_AHEAD_SEC)) {
      let blob: Blob;
      if (fed === 0) await firstPick;
      if (s !== session || !sb) return;
      const it = items[fed];
      const p = ensure(it);
      const w = whenLive(it.key);
      const first = await Promise.race([p.then(() => "whole", () => "whole"), w.ready.then(() => "live")]);
      w.cancel();
      const L = live.get(it.key);
      if (s !== session) return;
      if (first === "live" && L && sb && audio) {
        const got = await streamClip(it, L, p, s);
        if (got === "stop") return;
        if (got === "done") {
          void p.then((b) => alignClip(it, b)).catch(() => {});
          fed++;
          continue;
        }
        // "failed": fall through, so the error is handled like any clip that could not be had.
      }
      try {
        blob = await p;
      } catch (e) {
        if (s !== session) return;
        if (e instanceof Fallback || fellBack) {
          const why = fellBack ?? (e as Error).message;
          // The track still holds recorded passages: let them play out, then the device voice takes this one.
          if (fed > idx) gap = { i: fed, why };
          else toSpeech(idx, s, why);
          return;
        }
        if (fed > idx) {
          // The voice still has audio queued: try again shortly (no timeupdate once it runs out).
          setTimeout(() => s === session && void feed(s), 5000);
          return;
        }
        fail(e);
        return;
      }
      const al = alignClip(it, blob);
      if (fed === 0 && seekWord !== null) await Promise.race([al, wait(2500)]);
      const buf = await blob.arrayBuffer();
      if (s !== session || !sb || !audio) return;
      // Keep a minute behind the voice for "back 10 s"; drop the rest so the buffer never fills.
      const b = sb.buffered;
      if (b.length && audio.currentTime - b.start(0) > 120) await sbDo((x) => x.remove(0, audio!.currentTime - 60));
      try {
        await sbDo((x) => x.appendBuffer(buf));
      } catch (e) {
        if (s !== session) return;
        if (e instanceof DOMException && e.name === "QuotaExceededError") {
          setTimeout(() => s === session && void feed(s), 3000);
          return;
        }
        throw e;
      }
      if (!sb) return;
      ends[fed] = sb.buffered.length ? sb.buffered.end(sb.buffered.length - 1) : 0;
      if (fed === 0) seekToWord(items[0], ends[0], true);
      fed++;
    }
    if (s === session && ms?.readyState === "open" && fed >= items.length && sb && !sb.updating) ms.endOfStream();
  } catch (e) {
    if (s === session) fail(e);
  } finally {
    feeding = false;
  }
}

/** Which clip a time on the track falls in. */
function trackClip(t: number): number {
  let k = idx;
  const top = liveIx >= 0 ? liveIx + 1 : fed;
  while (k > 0 && ends[k - 1] > t) k--;
  while (k < top - 1 && ends[k] <= t) k++;
  return k;
}

/** Which clip the track is on, from where it is playing. */
function onTime() {
  if (!audio) return;
  if (checkSleepTimer()) return;
  if (mse) {
    const k = trackClip(audio.currentTime);
    if (k !== idx) {
      // Safety net: the end-time check in checkSleepTimer normally stops before this clip is entered.
      if (k > idx && hitChapterStop(k)) return;
      idx = k;
      useListen.setState(at(k));
      pump();
    }
    if (gap && fed === gap.i && audio.currentTime >= ends[fed - 1] - 0.25) return takeGap();
    void feed(session);
  }
  // Screen off: no frames, but the saved place still follows the voice.
  if (document.hidden) wordTick(performance.now(), false);
}

function takeGap() {
  const g = gap;
  gap = null;
  if (g) toSpeech(g.i, session, g.why);
}

/** Reading with the device voice only because a passage could not be had; the recorded voice returns when one can. */
let degraded = false;
let devRead = 0;
let devWhy = "";
let curIx: DocIndex | null = null;
let curHasH2 = false;

/* ----- a book whose rest is still loading (lib/finish-import.ts), and text replaced under the voice ----- */

const WAIT_NOTE = "Loading the rest of the book…";
/** A clip the voice reached but could not play yet because the loaded text ended there. */
let waitIdx: number | null = null;
/** The rest of the book is still on its way (and has not failed). */
const loadingMore = () => isLoadingMore(curIx?.article);
/**
 * Clips the voice may play now. While the rest of the book loads, the last clip is held back: it ends where the
 * loaded text ends, and the full text will carry it on, so its words would change.
 */
const playable = () => Math.max(0, items.length - (loadingMore() ? 1 : 0));
/** Everything loaded so far is in the track and the voice is about to run out of it. */
const waitingForRest = () => loadingMore() && mse && fed >= playable();

/** The text for the clips ahead was replaced: carry on from the same place in the new text, or wait if the voice was waiting for it. */
function resumeWait() {
  if (waitIdx !== null && (waitIdx < playable() || !loadingMore())) {
    const i = waitIdx;
    waitIdx = null;
    // Paused while it waited: be ready there, without a sound.
    if (useListen.getState().status === "paused") return holdAt(i);
    void playAt(i, session);
  }
  if (mse) void feed(session);
}

/**
 * The book's text was replaced while it is being read aloud (the rest of a long PDF arrived, the model pass or a
 * re-format ran). The clips already played, playing or queued in the track are kept as they are; the clips after
 * them are taken from a new plan of the new text, from the first one whose words changed. Clips whose words did not
 * change keep their recorded audio (the cache is keyed by words). Only when the clip being heard has itself
 * changed does reading start again, from the same sentence of the new text.
 */
export function replanListening(ix: DocIndex) {
  const old = curIx;
  if (!old || old === ix || ix.article.id !== bookId) return;
  const status = useListen.getState().status;
  if (status === "idle" || status === "error" || !items.length) return;
  curIx = ix;
  curHasH2 = ix.article.blocks.some((b) => b.type === "h2");
  const base = Math.min(idx, items.length - 1);
  const cur = items[base];
  const next = planBook(ix.article, cur.block).items;
  // Clips already in the track (or the one playing) cannot change under the voice.
  const locked = mse ? Math.max(fed, liveIx + 1, base + 1) : base + 1;
  const { j, diverge, ok } = reconcile(items, base, next, locked);
  if (!ok) return restartAt(old, ix);
  const tail = next.slice(j + diverge - base);
  items.length = diverge;
  for (const t of tail) items.push(t);
  for (const [i, url] of urls) {
    if (i >= diverge) {
      URL.revokeObjectURL(url);
      urls.delete(i);
    }
  }
  recNext = Math.min(recNext, diverge);
  if (sleepTimer.getState().kind === "chapter") sleepTimer.setAnchor(nextChapterAnchor(items, idx, curHasH2));
  countReady();
  pump();
  resumeWait();
}

/** Start reading again from the sentence the voice is on, found in the new text. */
function restartAt(old: DocIndex, ix: DocIndex) {
  const st = useListen.getState();
  const pos = wordPos ?? (st.block ? { block: st.block, off: st.off ?? 0 } : null);
  if (!pos) return stopListening();
  const pct = (old.order.get(pos.block) ?? 0) / Math.max(1, old.article.blocks.length);
  const r = remapProgress({ block: pos.block, off: pos.off, pct, at: Date.now() }, createRemapContext(old.article, ix.article));
  startListening(ix, r.block, undefined, r.off, true);
  if (st.status === "paused") {
    if (speech) {
      session++;
      speechSynthesis.cancel();
      speakOnPlay = true;
    } else {
      if (!mse) holdPaused = true;
      audio?.pause();
    }
    say("pause");
  }
}

/** Paused, with the place moved to clip `i`: play starts there. */
function holdAt(i: number) {
  if (speech) {
    idx = i;
    speakOnPlay = true;
    useListen.setState(at(i));
  } else {
    holdPaused = true;
    void playAt(i, session);
  }
}

/** After a passage read by the device voice: if the next one is saved or in Drive, go back to the recorded voice from it. */
function afterDevice(i: number, s: number) {
  if (hitChapterStop(i + 1)) return;
  const nx = items[i + 1];
  if (!degraded || !nx || !curIx || !(saved.has(nx.key) || inDrive.has(nx.key))) return void playAt(i + 1, s);
  const n = devRead;
  const why = devWhy;
  startListening(curIx, nx.block, undefined, nx.off || undefined);
  useListen.setState({ note: `Read ${n} passage${n === 1 ? "" : "s"} with this device's voice: ${why}` });
}

function toSpeech(i: number, s: number, message: string) {
  if (!("speechSynthesis" in window)) {
    fail(message);
    return;
  }
  speech = true;
  degraded = true;
  devWhy = message;
  mse = false;
  if (audio) {
    audio.onpause = audio.onwaiting = audio.onplaying = audio.ontimeupdate = audio.onended = null;
    audio.pause();
  }
  useListen.setState({ note: message, device: true });
  if (useListen.getState().status === "paused") return holdAt(i);
  void playAt(i, s);
}

/* ----- read-along: which word is being said ----- */

/** The voice's own word start times (seconds into the clip's audio) by clip key: from the speech route, or saved with the clip. */
const wordTimes = new Map<string, number[]>();
/** Word times worked out from the clip's own pauses (lib/align.ts): sentence-accurate, used when the voice gave none. */
const pauseTimes = new Map<string, number[]>();
/** Clips whose pauseTimes came from the first part of the audio only (still arriving). */
const heardSoFar = new Set<string>();
const aligning = new Map<string, Promise<void>>();
const settled = (key: string) => wordTimes.has(key) || (pauseTimes.has(key) && !heardSoFar.has(key));
/** Loudness of some MP3 audio, decoded small (8 kHz). */
async function loudnessOf(buf: ArrayBuffer): Promise<Float32Array | null> {
  const Ctx = window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (!Ctx) return null;
  const ab = await new Ctx(1, 8000, 8000).decodeAudioData(buf);
  return loudness(ab.getChannelData(0), ab.sampleRate);
}
function setHeard(it: Item, st: number[], soFar: boolean) {
  pauseTimes.set(it.key, st);
  if (soFar) heardSoFar.add(it.key);
  else heardSoFar.delete(it.key);
  if (tl?.key === it.key) tl = null;
}
/** While a clip is still arriving: line up the part heard so far (the rest follows at the pace found). */
let soFarBusy = false;
async function alignSoFar(it: Item, bytes: Uint8Array) {
  if (soFarBusy || settled(it.key)) return;
  soFarBusy = true;
  try {
    const env = await loudnessOf(bytes.slice().buffer);
    const st = env && alignByPauses(it.text, env, { rate: rateOf(it.voice.id) });
    if (st && !settled(it.key)) setHeard(it, st, true);
  } catch {
    // A cut-off last frame can stop the decoder: try again with the next piece.
  } finally {
    soFarBusy = false;
  }
}
/** Find a clip's sentence times from its sound (~0.2 s of work), once per clip. */
function alignClip(it: Item, blob: Blob): Promise<void> {
  if (settled(it.key)) return Promise.resolve();
  const had = aligning.get(it.key);
  if (had) return had;
  const p = (async () => {
    try {
      const env = await loudnessOf(await blob.arrayBuffer());
      const st = env && alignByPauses(it.text, env);
      if (st) setHeard(it, st, false);
    } catch {
      // Undecodable here: the estimate stays.
    } finally {
      aligning.delete(it.key);
    }
  })();
  aligning.set(it.key, p);
  return p;
}
// Dev-only probe for the listen tests: the first clips and their heard times.
if (process.env.NODE_ENV !== "production" && typeof window !== "undefined")
  (window as unknown as { __glossListen?: unknown }).__glossListen = () => ({
    idx,
    items: items.slice(0, 2).map((x) => ({ key: x.key, text: x.text, heard: pauseTimes.get(x.key) ?? null })),
  });
type Timeline = { key: string; span: number; exact: boolean; toks: Tok[]; starts: number[] };
let tl: Timeline | null = null;
/** The word being said, as a block and character offset: the place that gets saved. */
let wordPos: { block: string; off: number } | null = null;
let lastWord = "";
/** The saved place follows the word every little while (each write syncs to the server); pause, stop and screen-off save the exact word at once. */
let offAt = 0;
const OFF_EVERY = 20_000;

/** Device voice: when it started the clip, time spent paused, the last word the browser reported, and its rate. */
let sp = { t0: 0, paused: 0, pausedAt: 0, ch: -1, rate: 1 };
/** Letters-worth of speech per second at rate 1, learned from clips the device voice has finished. */
const CPS0 = 17;
const cpsBy = new Map<string, number>();
let units = { key: "", n: 0 };

/** The word times of a clip: the voice's own when we have them, else an estimate spread over its known length. */
function timelineFor(it: Item, span: number, real: boolean): Timeline | null {
  const own = real ? wordTimes.get(it.key) : undefined;
  if (own) {
    if (tl?.key === it.key && tl.exact) return tl;
    return (tl = { key: it.key, span: 0, exact: true, toks: tokens(it.text), starts: own });
  }
  const heard = pauseTimes.get(it.key);
  if (heard) {
    if (tl?.key === it.key && tl.span === -1) return tl;
    return (tl = { key: it.key, span: -1, exact: false, toks: tokens(it.text), starts: heard });
  }
  if (!(span > 0.3)) return null;
  if (tl?.key === it.key && !tl.exact && Math.abs(tl.span - span) < 0.02) return tl;
  return (tl = { key: it.key, span, exact: false, toks: tokens(it.text), starts: estimateStarts(it.text, span) });
}

/**
 * Work out the word being said right now from the audio's clock, light it, and keep the saved place near it.
 * Stateless on purpose: a skip, a speed change or a resume mid-paragraph can't leave it pointing at the wrong word.
 */
function wordTick(now: number, dom = true) {
  if (!items.length || useListen.getState().status === "idle") return;
  let k = idx;
  let line: Timeline | null = null;
  let i = 0;
  if (speech) {
    const it = items[idx];
    const cps = cpsBy.get(useListen.getState().voice.id) ?? CPS0;
    if (units.key !== it.key) units = { key: it.key, n: speechUnits(it.text) };
    line = timelineFor(it, units.n / (cps * sp.rate), false);
    if (!line) return;
    if (sp.ch >= 0) {
      // The browser reports each word as it starts: the last word begun at or before that character.
      while (i + 1 < line.toks.length && line.toks[i + 1].s <= sp.ch) i++;
    } else i = wordAt(line.starts, (now - sp.t0 - sp.paused) / 1000);
  } else {
    if (!audio) return;
    let rel: number;
    let span: number;
    if (mse) {
      const t = audio.currentTime;
      k = trackClip(t);
      if (k >= (liveIx >= 0 ? liveIx + 1 : fed) || ends[k] === undefined) return;
      const a = k > 0 ? ends[k - 1] : 0;
      rel = t - a;
      span = ends[k] - a;
      if (k !== idx) {
        idx = k;
        useListen.setState(at(k));
        pump();
      }
    } else {
      // Clip by clip: only a clip's own audio counts (not the silence that unlocks playback).
      if (!audio.src.startsWith("blob:")) return;
      rel = audio.currentTime;
      span = Number.isFinite(audio.duration) ? audio.duration : 0;
    }
    line = timelineFor(items[k], span, true);
    if (!line) return;
    i = wordAt(line.starts, rel + 0.04);
  }
  const tok = line.toks[i];
  const it = items[k];
  if (!tok || !it) return;
  const loc = locate(it, tok.s);
  // Estimated word times drift over a ~4 min clip: light the whole sentence then, the word only when the times are the voice's own.
  const exact = line.exact || (speech && sp.ch >= 0);
  const [from, to] = exact ? [tok.s, tok.e] : sentenceIn(it, tok.s);
  const lit = exact ? loc : locate(it, from);
  const key = `${lit.block}:${lit.off}:${to - from}`;
  if (dom && key !== lastWord) {
    if (showWord(lit.block, lit.off, lit.off + (to - from))) lastWord = key;
  }
  const movedBlock = wordPos && wordPos.block !== loc.block;
  wordPos = loc;
  if (movedBlock || now - offAt > OFF_EVERY) {
    offAt = now;
    useListen.setState({ block: loc.block, off: loc.off });
  }
}

/* The frame loop: only while the voice is playing (or a glide to the reading spot is finishing), and only while the page is on screen. */
let raf = 0;
let lastFrame = 0;
let lastTick = 0;
function frame(now: number) {
  raf = 0;
  if (document.visibilityState !== "visible") return;
  const playing = useListen.getState().status === "playing";
  if (playing && now - lastTick >= 40) {
    lastTick = now;
    wordTick(now);
  }
  const busy = followFrame(Math.min(50, Math.max(4, lastFrame ? now - lastFrame : 16)), now);
  lastFrame = now;
  if (playing || busy) raf = requestAnimationFrame(frame);
  else lastFrame = 0;
}
function kick() {
  if (!raf && typeof document !== "undefined" && document.visibilityState === "visible" && useListen.getState().status !== "idle") raf = requestAnimationFrame(frame);
}
if (typeof document !== "undefined") {
  bindFollow({ frozen: () => holdOpen || pickOn, wake: kick });
  useListen.subscribe((st, prev) => st.status === "playing" && prev.status !== "playing" && kick());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") kick();
    else flushSpot();
  });
}

/** Write the current word into the shared state now (pause, stop, screen off). */
function flushSpot() {
  const st = useListen.getState();
  if (wordPos && (st.block !== wordPos.block || st.off !== wordPos.off)) useListen.setState({ block: wordPos.block, off: wordPos.off });
}

/* ----- clip by clip (device voice, HeyGen, and browsers without MediaSource) ----- */

function release(upTo: number) {
  for (const [i, url] of urls) {
    if (i < upTo) {
      URL.revokeObjectURL(url);
      urls.delete(i);
    }
  }
}

/** Clip-by-clip modes: the clip to play is still being fetched. */
let fetching = false;

async function playAt(i: number, s: number, startLoc?: { block: string; off: number }) {
  if (s !== session) return;
  if (i >= playable()) {
    // The loaded text is read to its end: wait for the rest of the book rather than finish.
    if (!loadingMore()) return stopListening();
    waitIdx = i;
    if (!holdPaused) say("wait");
    holdPaused = false;
    return;
  }
  if (speech) {
    idx = i;
    say("play", at(i));
    spokeAt = Date.now();
    const u = new SpeechSynthesisUtterance(items[i].text);
    u.rate = useListen.getState().rate;
    const me = (sp = { t0: performance.now(), paused: 0, pausedAt: 0, ch: -1, rate: u.rate });
    lastWord = "";
    u.onstart = () => (me.t0 = performance.now());
    // Many voices report each word as it starts; where they don't, the estimate (learned from earlier clips) carries it.
    u.onboundary = (e) => {
      if (s !== session || e.name !== "word") return;
      if (checkSleepTimer()) return;
      me.ch = e.charIndex;
      if (document.hidden) wordTick(performance.now(), false);
    };
    const want = useListen.getState().voice;
    if (want.engine === "browser") {
      const v = speechSynthesis.getVoices().find((x) => x.voiceURI === want.id);
      if (v) u.voice = v;
    }
    u.volume = Math.max(0.05, sleepTimer.evaluate().volume);
    u.onend = () => {
      if (s !== session) return;
      // The device voice cannot be faded: a timer that ran out mid-passage stops here, at the end of the passage.
      if (checkSleepTimer(i)) return;
      // How long the clip really took teaches the estimate for the next ones.
      const dur = (performance.now() - me.t0 - me.paused) / 1000;
      if (dur > 1.5 && !me.pausedAt) {
        const id = useListen.getState().voice.id;
        const learned = speechUnits(items[i].text) / (dur * me.rate);
        cpsBy.set(id, Math.min(45, Math.max(8, (cpsBy.get(id) ?? CPS0) * 0.6 + learned * 0.4)));
      }
      if (degraded) devRead++;
      afterDevice(i, s);
    };
    u.onerror = (e) => {
      if (s === session && e.error !== "interrupted" && e.error !== "canceled") fail("The voice stopped.");
    };
    speechSynthesis.speak(u);
    return;
  }
  if (!audio) return;
  idx = i;
  const ready = urls.has(i);
  if (ready) useListen.setState(startLoc ?? at(i));
  // Moving while paused stays paused (holdPaused): no spinner for a voice nobody asked to hear yet.
  else if (holdPaused) useListen.setState(startLoc ?? at(i));
  else say("load", startLoc ?? at(i));
  let url = urls.get(i);
  if (!url) {
    fetching = true;
    if (i === 0) await firstPick;
    if (s !== session || !audio) return;
    try {
      const blob = await ensure(items[i]);
      url = URL.createObjectURL(blob);
      urls.set(i, url);
      const al = alignClip(items[i], blob);
      if (i === 0 && seekWord !== null) await Promise.race([al, wait(2500)]);
    } catch (e) {
      if (s !== session) return;
      fetching = false;
      if (e instanceof Fallback || fellBack) return toSpeech(i, s, fellBack ?? (e as Error).message);
      fail(e);
      return;
    }
  }
  if (s !== session || !audio) return;
  fetching = false;
  pump();
  // The next clip, ready in memory before this one ends.
  if (i + 1 < playable() && !urls.has(i + 1))
    ensure(items[i + 1])
      .then((b) => {
        if (s !== session || urls.has(i + 1)) return;
        urls.set(i + 1, URL.createObjectURL(b));
        void alignClip(items[i + 1], b);
      })
      .catch(() => {});
  release(i - 1);
  audio.src = url;
  if (i === 0 && seekWord !== null) {
    const first = items[0];
    audio.addEventListener("loadedmetadata", () => audio && Number.isFinite(audio.duration) && seekToWord(first, audio.duration, true), { once: true });
  }
  if (seekFromEnd !== null) {
    const back = seekFromEnd;
    seekFromEnd = null;
    audio.addEventListener("loadedmetadata", () => audio && Number.isFinite(audio.duration) && (audio.currentTime = Math.max(0, audio.duration - back)), { once: true });
  }
  applyRate();
  if (holdPaused) {
    holdPaused = false;
    say("pause");
    return;
  }
  try {
    await audio.play();
    if (s === session && !audio.paused) say("play");
  } catch (e) {
    if (s === session && !blocked(e) && !(e instanceof DOMException && e.name === "AbortError")) fail("This passage wouldn't play.");
  }
}

/** within: characters into the first clip where the voice should start (0: its beginning). */
type Plan = { items: Item[]; voice: VoiceChoice; speech: boolean; heygen: boolean; vkey: string; within: number };

/** Local add-on: a book cut into the clips it is read in, from a point (or the start), in its voice. */
export function planBook(article: Article, fromBlock: string | null = null, fromText?: string, fromOffset?: number): Plan {
  const voice = voiceFor(article.id);
  // The reader's own Together key wins; otherwise the voice picked for this book.
  const speech = voice.engine === "browser";
  const heygen = voice.engine === "heygen";
  const fish = voice.engine === "fish";
  const pack = fish || heygen;
  // The device voice stops on long utterances in some browsers: short passages.
  // Fish packs multiple paragraphs into ~3,600-char clips to fit whole books inside OpenRouter's daily cap.
  const max = speech ? 220 : heygen ? HEYGEN_MAX_CHARS : fish ? FISH_MAX_CHARS : TTS_MAX_CHARS;
  const vk = voiceKey(voice);
  const blocks = article.blocks;
  const announceVisuals = Boolean(useStore.getState().settings.announceVisuals);
  let at = Math.max(0, fromBlock ? blocks.findIndex((b) => b.id === fromBlock) : 0);
  // A place saved in a note (the Notes section, or a footnote): read on from the text just before it.
  if (blocks[at]?.aside) {
    let k = at;
    while (k > 0 && (blocks[k].aside || !SPOKEN.has(blocks[k].type))) k--;
    if (k !== at) { at = k; fromOffset = undefined; fromText = undefined; }
  }
  // If the target block itself isn't spoken (e.g. an image or rule), advance to the next spoken block.
  let targetIdx = at;
  if (fromBlock) {
    while (targetIdx < blocks.length && (blocks[targetIdx].aside || !SPOKEN.has(blocks[targetIdx].type) || !blockText(blocks[targetIdx]).trim())) targetIdx++;
    if (targetIdx !== at) { fromOffset = undefined; fromText = undefined; }
  }
  const targetBlock = fromBlock ? blocks[targetIdx]?.id ?? null : null;

  if (pack) {
    // Pack deterministically from block 0 so cache keys in IndexedDB / Drive are identical from any starting point.
    let targetOff = 0;
    if (targetBlock && targetIdx === at) {
      const tb = blocks[targetIdx];
      const full = tb ? blockText(tb) : "";
      if (fromOffset) {
        let o = Math.min(fromOffset, full.length);
        while (o > 0 && /\S/.test(full[o - 1] ?? "") && /\S/.test(full[o] ?? "")) o--;
        targetOff = o;
      } else if (fromText) {
        const trimmed = full.trim();
        let k = trimmed.indexOf(fromText);
        if (k < 0) k = trimmed.indexOf(fromText.slice(0, 15));
        if (k > 0) targetOff = k + (full.length - full.trimStart().length);
      }
    }
    const out: Item[] = [];
    let batchText = "";
    let batchSpans: Span[] = [];
    let batchBody = false;
    let batchBoundary: "h2" | "h3" | undefined;
    const flush = () => {
      if (!batchSpans.length) return;
      out.push({
        block: batchSpans[0].block,
        off: batchSpans[0].off,
        text: batchText,
        key: clipKey(article.id, vk, batchText),
        voice,
        ...(batchSpans.length > 1 ? { spans: batchSpans } : {}),
        ...(batchBoundary ? { chapterBoundary: batchBoundary } : {}),
      });
      batchText = "";
      batchSpans = [];
      batchBody = false;
      batchBoundary = undefined;
    };
    for (const b of blocks) {
      const visualCue =
        announceVisuals && (b.type === "figure" || b.type === "table") && b.spokenSummary?.trim()
          ? b.spokenSummary.trim()
          : "";
      if (!visualCue && (!SPOKEN.has(b.type) || b.aside)) continue;
      const full = visualCue || blockText(b);
      const t = full.trim();
      if (!t) continue;
      // Start every chapter on a fresh clip so chapters align cleanly and jump straight to 0s.
      // A numeral heading followed by a title heading stays in one clip: never a request for "XCVI" alone.
      const heading = b.type === "h2" || b.type === "h3";
      if (heading && batchBody) flush();
      if (heading && !batchBoundary) batchBoundary = b.type as "h2" | "h3";
      let pos = 0;
      for (const c of chunks(t, false, max)) {
        const k = full.indexOf(c, pos);
        const off = k >= 0 ? k : pos;
        pos = off + c.length;
        if (batchText && batchText.length + 2 + c.length > max) flush();
        const start = batchText ? batchText.length + 2 : 0;
        batchText = batchText ? `${batchText}\n\n${c}` : c;
        batchSpans.push({ block: b.id, off, start, end: start + c.length });
      }
      // After the loop: a flush for size inside it clears the flag, but this paragraph's text is still in the batch.
      if (!heading) batchBody = true;
    }
    flush();

    let start = 0;
    let within = 0;
    if (targetBlock) {
      let found = false;
      for (let i = 0; i < out.length; i++) {
        const it = out[i];
        const spans = it.spans ?? [{ block: it.block, off: it.off, start: 0, end: it.text.length }];
        let matched: Span | null = null;
        for (const sp of spans) {
          if (sp.block !== targetBlock) continue;
          if (sp.off <= targetOff || !found) matched = sp;
        }
        if (matched) {
          found = true;
          start = i;
          within = matched.start + Math.max(0, Math.min(targetOff - matched.off, matched.end - matched.start));
        } else if (found) break;
      }
    }
    return { items: out.slice(start), voice, speech, heygen, vkey: vk, within };
  }

  let first = true;
  // Where in the first block the voice should start. Device voice: the text is cut there (it is not cached).
  // Other voices: whole paragraphs as ever (same clips as the download), then seek inside the first clip.
  let target = -1;
  const out: Item[] = [];
  for (const b of blocks.slice(at)) {
    const visualCue =
      announceVisuals && (b.type === "figure" || b.type === "table") && b.spokenSummary?.trim()
        ? b.spokenSummary.trim()
        : "";
    if (!visualCue && (!SPOKEN.has(b.type) || b.aside)) continue;
    const full = visualCue || blockText(b);
    let t = full.trim();
    // Picked mid-paragraph: start at that sentence (a one-off clip; whole paragraphs are the ones saved for later).
    let cut = false;
    // Where the cut starts in the block's text, when known exactly.
    let cutAt = -1;
    if (first && fromOffset && b.id === targetBlock) {
      // A saved place is a word: never start in the middle of one.
      let o = Math.min(fromOffset, full.length);
      while (o > 0 && /\S/.test(full[o - 1] ?? "") && /\S/.test(full[o] ?? "")) o--;
      target = o;
      if (speech) {
        t = full.slice(o).trim();
        cutAt = o + (full.length - o - full.slice(o).trimStart().length);
        cut = true;
      }
    } else if (first && fromText && b.id === targetBlock) {
      let k = t.indexOf(fromText);
      if (k < 0) k = t.indexOf(fromText.slice(0, 15));
      if (k > 0) {
        target = k;
        if (speech) {
          t = t.slice(k);
          cut = true;
        }
      }
    }
    if (!t) continue;
    // Where each clip starts in the block's text, so the saved position can point at its sentence.
    let pos = cut ? (cutAt >= 0 ? cutAt : Math.max(0, full.indexOf(t.slice(0, 40)))) : 0;
    const chBoundary = b.type === "h2" || b.type === "h3" ? b.type : undefined;
    let firstClipOfBlock = true;
    for (const c of chunks(t, cut, max)) {
      const k = full.indexOf(c, pos);
      const off = k >= 0 ? k : pos;
      pos = off + c.length;
      out.push({
        block: b.id,
        off,
        text: c,
        key: clipKey(article.id, vk, c),
        voice,
        ...(firstClipOfBlock && chBoundary ? { chapterBoundary: chBoundary } : {}),
      });
      firstClipOfBlock = false;
    }
    first = false;
  }
  let start = 0;
  let within = 0;
  if (target > 0) {
    for (let i = 0; i < out.length && out[i].block === targetBlock; i++) {
      if (out[i].off > target) break;
      start = i;
      within = target - out[i].off;
    }
  }
  return { items: out.slice(start), voice, speech, heygen, vkey: vk, within };
}

/** A download started from the Listen shelf: leaving a book doesn't stop it. */
let shelfRec = false;

/** Local add-on: record a whole book ahead (the Listen shelf's "Download"), without playing it. */
export function recordBook(article: Article): "device" | "started" {
  const p = planBook(article);
  if (p.speech || p.voice.engine === "edge") return "device";
  if (bookId !== article.id && useListen.getState().status !== "idle") stopListening();
  if (useListen.getState().status === "idle") {
    bookId = article.id;
    vkey = p.vkey;
  }
  markListen(article.id, p.voice);
  void startRecorder(p.items).then(() => {
    if (recFor.startsWith(`${article.id}|`)) shelfRec = true;
  });
  return "started";
}

export function startListening(ix: DocIndex, fromBlock: string | null, fromText?: string, fromOffset?: number, cutNow = false) {
  teardown();
  curIx = ix;
  bookId = ix.article.id;
  loadVoice(bookId);
  const p = planBook(ix.article, fromBlock, fromText, fromOffset);
  const { voice, heygen } = p;
  speech = p.speech;
  vkey = p.vkey;
  if (speech && !("speechSynthesis" in window)) {
    fail("This browser can't read aloud.");
    return;
  }
  items = p.items;
  markListen(bookId, voice);
  if (!items.length) {
    fail("Nothing to read aloud from here.");
    return;
  }
  const s = ++session;
  curHasH2 = ix.article.blocks.some((b) => b.type === "h2");
  // An end-of-chapter timer follows the reader: after any replan it stops at the end of the chapter now being read.
  if (sleepTimer.getState().kind === "chapter") sleepTimer.setAnchor(nextChapterAnchor(items, 0, curHasH2));
  degraded = false;
  holdPaused = false;
  speakOnPlay = false;
  useListen.setState({ device: false });
  devRead = 0;
  gap = null;
  wordPos = null;
  lastWord = "";
  lastTick = 0;
  offAt = performance.now();
  tl = null;
  wordTimes.clear();
  seekWord = null;
  if (!speech && p.within > 0) {
    const toks = tokens(items[0].text);
    seekWord = Math.max(0, toks.filter((k) => k.s < p.within).length);
    if (seekWord >= toks.length) seekWord = null;
  }
  const startLoc = p.within > 0 ? locate(items[0], p.within) : at(0);
  followStart();
  say("load", startLoc);
  if (speech) {
    void playAt(0, s);
    return;
  }

  // Resuming deep inside a clip nobody has recorded yet: the voice would have to make everything before the
  // spot first (~1 s per 5 s of audio). Record from the saved sentence instead: one extra request, sound in ~1 s.
  // `cutNow` (the text was swapped under the voice): never replay from the clip's start while the new clip is made.
  const cut = p.within >= (cutNow ? 1 : CUT_MIN) ? cutFrom(items[0], p.within) : null;
  firstPick = Promise.resolve();
  if (cut) {
    const full = items[0];
    let picked = () => {};
    firstPick = new Promise<void>((r) => (picked = r));
    void startRecorder(items, async () => {
      try {
        if (!saved.has(full.key)) await Promise.race([driveListing, wait(4000)]);
        if (s === session && items[0] === full && !saved.has(full.key) && !inDrive.has(full.key)) {
          items[0] = cut;
          seekWord = null;
        }
      } finally {
        picked();
      }
    });
  } else void startRecorder(items);
  audio ??= new Audio();
  audio.preload = "auto";
  audio.volume = sleepTimer.evaluate().volume;
  mse = !heygen && canMse();
  audio.onended = () => {
    if (mse) stopListening();
    // Only a spoken clip ending moves on; the unlocking silence ending must not.
    else if (audio?.src.startsWith("blob:")) {
      if (hitChapterStop(idx + 1)) return;
      void playAt(idx + 1, session);
    }
  };
  audio.ontimeupdate = onTime;
  // A skip while paused: light the word it landed on, and let the page follow.
  audio.onseeked = () => {
    wordTick(performance.now(), !document.hidden);
    kick();
  };
  audio.onwaiting = () => {
    if (session !== s) return;
    if (mse && gap && fed === gap.i) return takeGap();
    say(waitingForRest() ? "wait" : "stall");
    if (mse) void feed(s);
  };
  audio.onplaying = () => {
    applyRate();
    // Not for the silent clip that unlocks sound, nor one paused before this arrived.
    if (session === s && audio && !audio.paused && (mse || audio.src.startsWith("blob:"))) say("play");
  };
  // Paused by the system (a call, headphones out): show it, and don't resume by itself on unlock.
  audio.onpause = () => {
    if (session !== s || audio?.ended) return;
    if (isReading(useListen.getState().status)) flushSpot();
    say("pause");
  };
  applyRate();
  audio.onplay = applyRate;
  audio.onloadedmetadata = applyRate;

  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: ix.article.title, artist: ix.article.author ?? ix.article.source ?? "Boss" });
    navigator.mediaSession.setActionHandler("play", () => !isReading(useListen.getState().status) && toggleListening());
    navigator.mediaSession.setActionHandler("pause", () => isReading(useListen.getState().status) && toggleListening());
    try {
      navigator.mediaSession.setActionHandler("seekbackward", () => skip(-10));
      navigator.mediaSession.setActionHandler("seekforward", () => skip(10));
    } catch {}
  }

  if (mse) {
    idx = 0;
    startTrack(s);
    return;
  }
  // Unlock playback inside the click: later clips arrive after an await.
  audio.src = silence();
  audio.play().catch((e) => {
    if (s === session && blocked(e)) holdPaused = true;
  });
  void playAt(0, s, startLoc);
}

/** Local add-on: read aloud from the sentence holding a point in a paragraph (the selection bar's "Read from here"). */
export function readFromPoint(ix: DocIndex, block: string, offset: number) {
  const full = ix.texts.get(block) ?? "";
  let start = 0;
  for (const m of full.matchAll(/[.!?]["'”’)\]]*\s+/g)) {
    const e = (m.index ?? 0) + m[0].length;
    if (e <= offset) start = e;
    else break;
  }
  startListening(ix, block, undefined, start);
}

/** The user stopped (or the book ended): playback ends and the sleep timer is cancelled. */
export function stopListening() {
  teardown();
  sleepTimer.cancel();
}

/** Drop the current playback. Keeps the sleep timer: a seek or jump replans through here. */
function teardown() {
  session++;
  clearTimeout(chapterTimer);
  clearInterval(mseWatch);
  mseWatch = 0;
  feeding = false;
  fetching = false;
  waitIdx = null;
  gap = null;
  if (speech && typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
  if (audio) {
    audio.onended = null;
    audio.ontimeupdate = null;
    audio.onseeked = null;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  }
  if (msUrl) URL.revokeObjectURL(msUrl);
  msUrl = "";
  ms = null;
  sb = null;
  ends = [];
  fed = 0;
  release(Infinity);
  items = [];
  say("stop", { block: null, off: undefined, note: undefined, device: false });
  // (The place is saved by the player bar as the status turns idle, before this clears.)
  wordPos = null;
  lastWord = "";
  tl = null;
  followStop();
}

/** Leaving the book, or a new voice: the recorder stops too. */
export function stopAll() {
  stopListening();
  if (!shelfRec) stopRecorder();
}

function toggleListening() {
  const { status } = useListen.getState();
  if (status === "idle") return;
  if (status === "error") return retry();
  const pausing = status !== "paused";
  // Nothing to play yet: the rest of the book is coming.
  if (waitIdx !== null) return void say(pausing ? "pause" : "wait");
  if (speech) {
    if (pausing) {
      speechSynthesis.pause();
      sp.pausedAt = performance.now();
      flushSpot();
      say("pause");
    } else if (speakOnPlay) {
      // Moved while paused: speak from the new place (the old passage was cancelled).
      speakOnPlay = false;
      speechSynthesis.resume();
      void playAt(idx, session);
    } else {
      speechSynthesis.resume();
      if (sp.pausedAt) sp.paused += performance.now() - sp.pausedAt;
      sp.pausedAt = 0;
      say("play");
    }
    return;
  }
  if (!audio) return;
  if (pausing) {
    // Still fetching the clip: it must arrive quietly.
    if (fetching) holdPaused = true;
    audio.pause();
    say("pause");
    return;
  }
  applyRate();
  audio.volume = sleepTimer.evaluate().volume;
  if (fetching) {
    holdPaused = false;
    say("load");
    // This tap lets the browser play the clip when it lands.
    audio.play().catch(() => {});
    return;
  }
  // Stopped at a chapter end between clips: carry on with the next clip, not the one that finished.
  if (!mse && audio.ended) return void playAt(idx, session);
  say(audio.readyState >= 3 ? "play" : waitingForRest() ? "wait" : "load");
  audio.play().catch((e) => blocked(e));
}

/** Try the passage that failed again, from the word it stopped on. */
function retry() {
  if (!curIx) return stopListening();
  const here = wordPos ?? items[idx];
  startListening(curIx, here?.block ?? null, undefined, here?.off);
}

if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
  useListen.subscribe((st) => {
    navigator.mediaSession.playbackState = isReading(st.status) ? "playing" : st.status === "idle" ? "none" : "paused";
  });
}
/* Inside the Android app, a native service (lib/native.ts) keeps reading with the screen off. */
let sleepTickTimer = 0;
let chapterTimer = 0;
function pauseForSleep(note: string) {
  clearTimeout(chapterTimer);
  if (speech && typeof speechSynthesis !== "undefined") {
    speakOnPlay = true;
    speechSynthesis.cancel();
    sp.pausedAt = performance.now();
  }
  if (audio) {
    audio.pause();
    audio.volume = 1;
  }
  flushSpot();
  clearTimeout(nativeIdle);
  if (nativeOn) {
    nativeOn = false;
    native()?.stop().catch(() => {});
  }
  sleepTimer.cancel();
  say("pause", { note });
}

/** Block id that starts the next chapter, from the live plan and position (read at click time, never at render). */
function currentChapterAnchor(): string | null {
  return nextChapterAnchor(items, idx, curHasH2);
}

/**
 * Track mode: stop exactly where the chapter's last clip ends on the media timeline, whatever clips
 * were crossed since the last check. A one-shot timer lands on the end between timeupdates.
 */
function checkChapterEnd(): boolean {
  clearTimeout(chapterTimer);
  const st = sleepTimer.getState();
  if (st.kind !== "chapter" || !mse || !audio || audio.paused) return false;
  const stop = chapterStopIndex(items, st.anchor, curHasH2);
  const end = stop > 0 ? ends[stop - 1] : 0;
  if (!(end > 0)) return false;
  const t = audio.currentTime;
  const rem = end - t;
  if (rem <= 0.02) {
    pauseForSleep("Stopped at end of chapter");
    if (t > end) audio.currentTime = end;
    return true;
  }
  audio.volume = rem <= 4 ? Math.max(0.04, Math.pow(rem / 4, 2)) : 1;
  chapterTimer = window.setTimeout(checkChapterEnd, Math.max(0, (rem * 1000) / (audio.playbackRate || 1) - 20));
  return false;
}

/**
 * Called on every tick, timeupdate, word boundary and when the page becomes visible.
 * `afterClip`: the device voice just finished that passage (the only place it may be stopped).
 */
function checkSleepTimer(afterClip?: number): boolean {
  const ev = sleepTimer.evaluate();
  if (ev.expired && (!speech || afterClip !== undefined)) {
    if (afterClip !== undefined && afterClip + 1 < items.length) {
      idx = afterClip + 1;
      useListen.setState(at(idx));
    }
    pauseForSleep("Sleep timer paused playback");
    return true;
  }
  if (checkChapterEnd()) return true;
  if (audio && !(mse && sleepTimer.getState().kind === "chapter")) {
    const want = ev.active ? ev.volume : 1;
    if (Math.abs(audio.volume - want) > 0.01) audio.volume = want;
  }
  return false;
}

/** Clip-by-clip modes: stop before clip `nextIdx` starts if it is (or is past) the chapter start. */
function hitChapterStop(nextIdx: number): boolean {
  const st = sleepTimer.getState();
  if (st.kind !== "chapter") return false;
  const stop = chapterStopIndex(items, st.anchor, curHasH2);
  if (stop < 1 || nextIdx < stop) return false;
  if ((speech || !mse) && nextIdx < items.length) {
    // The finished clip must not replay on resume: the next one is where play picks up.
    idx = nextIdx;
    useListen.setState(at(nextIdx));
  }
  pauseForSleep("Stopped at end of chapter");
  return true;
}

/** The countdown only runs while the voice is: freeze it on pause/stop/error, continue it on play. */
function syncSleepRunning() {
  if (isReading(useListen.getState().status)) sleepTimer.resume();
  else sleepTimer.pause();
}

if (typeof window !== "undefined") {
  sleepTimer.subscribe(() => {
    const st = sleepTimer.getState();
    syncSleepRunning();
    if (st.kind !== "off" && !sleepTickTimer) {
      sleepTickTimer = window.setInterval(() => {
        checkSleepTimer();
      }, 250);
    } else if (st.kind === "off" && sleepTickTimer) {
      clearInterval(sleepTickTimer);
      sleepTickTimer = 0;
      clearTimeout(chapterTimer);
      if (audio) audio.volume = 1;
    }
  });
  useListen.subscribe((st, prev) => st.status !== prev.status && syncSleepRunning());
  // A throttled interval (screen off) cannot be trusted: look at the clock whenever the page changes visibility.
  document.addEventListener("visibilitychange", () => void checkSleepTimer());
}

let nativeOn = false;
/** The book whose cover the lock screen has. */
let artOf: string | null = null;
async function sendArt(id: string) {
  const n = native();
  if (!n?.art || artOf === id) return;
  artOf = id;
  const cover = useStore.getState().library.find((x) => x.id === id)?.cover;
  const src = !cover ? null : cover.startsWith("/") ? cover : isPainted(cover) ? await paintedUrl(id, cover) : null;
  const data = src ? await fetch(src).then((r) => r.blob()).then(base64, () => undefined) : undefined;
  if (artOf === id) await n.art({ data }).catch(() => {});
}
let nativeIdle = 0;
if (typeof window !== "undefined") {
  // Defer cleanup of legacy Edge clips until the main thread is idle so it never blocks startup or playback.
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => void deleteEdgeClips(), { timeout: 5000 });
  else setTimeout(() => void deleteEdgeClips(), 4000);
  // A reload leaves no voice playing: make sure the service isn't left running either.
  native()?.stop().catch(() => {});
  // The notification's buttons.
  native()?.addListener?.("control", ({ action }) => {
    const reading = isReading(useListen.getState().status);
    if (action === "toggle" || (action === "play" && !reading) || (action === "pause" && reading)) toggleListening();
    else if (action === "back") skip(-10);
    else if (action === "forward") skip(10);
    else if (action === "stop") stopListening();
  });
}
useListen.subscribe((st, prev) => {
  const n = native();
  if (!n) return;
  const playing = isReading(st.status);
  clearTimeout(nativeIdle);
  if (st.status === "idle") {
    if (nativeOn) n.stop().catch(() => {});
    nativeOn = false;
    return;
  }
  // Paused or stopped by an error: let the phone sleep after a few minutes.
  if (!playing) nativeIdle = window.setTimeout(() => {
    nativeOn = false;
    n.stop().catch(() => {});
  }, 5 * 60_000);
  if (nativeOn && playing === isReading(prev.status)) return;
  nativeOn = true;
  const a = curIx?.article;
  const item = a && useStore.getState().library.find((x) => x.id === a.id);
  n.start({ title: item?.title ?? a?.title ?? "Boss", author: item?.author ?? a?.author ?? "", playing }).catch(() => {
    nativeOn = false;
  });
  if (a) void sendArt(a.id);
});
let noteTimer = 0;
useListen.subscribe((st, prev) => {
  if (st.note && st.note !== prev.note) {
    clearTimeout(noteTimer);
    noteTimer = window.setTimeout(() => useListen.setState({ note: undefined }), 8000);
  }
});

/** Phones sometimes pause the voice behind a locked screen: pick it up again when the page wakes. */
if (typeof document !== "undefined") {
  const wake = () => {
    if (!audio || speech || useListen.getState().status !== "playing") return;
    if (mse) void feed(session);
    if (audio.paused) audio.play().catch(() => {});
    else if (!mse && audio.ended) void playAt(idx + 1, session);
  };
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("focus", wake);
  window.addEventListener("pageshow", wake);
}

/** When the voice began the passage it is on (the device voice can't seek, so skips go by passage). */
let spokeAt = 0;
/** ±10s while paused moves the place but stays paused: the next clip loads without playing (holdPaused),
    or the device voice waits to speak until play (speakOnPlay). */
let holdPaused = false;
let speakOnPlay = false;
/** After a step back into the passage before: how far from its end to begin. */
let seekFromEnd: number | null = null;

/** Local add-on: back or forward ten seconds, across passages when needed. */
function skip(sec: number) {
  if (useListen.getState().status === "idle" || !items.length) return;
  const paused = useListen.getState().status === "paused";
  if (speech) {
    const back = sec < 0 && Date.now() - spokeAt < 3000 ? -1 : 0;
    const to = Math.max(0, Math.min(items.length - 1, idx + (sec < 0 ? back : 1)));
    const s = ++session;
    speechSynthesis.cancel();
    if (paused) {
      idx = to;
      speakOnPlay = true;
      useListen.setState(at(to));
      return;
    }
    void playAt(to, s);
    return;
  }
  if (!audio) return;
  if (mse) {
    const b = audio.buffered;
    if (!b.length) return;
    audio.currentTime = Math.max(b.start(0), Math.min(b.end(b.length - 1) - 0.25, audio.currentTime + sec));
    return;
  }
  const t = audio.currentTime + sec;
  if (t < 0) {
    if (idx === 0) audio.currentTime = 0;
    else {
      seekFromEnd = -t;
      holdPaused = paused;
      void playAt(idx - 1, session);
    }
  } else if (Number.isFinite(audio.duration) && t >= audio.duration) {
    holdPaused = paused;
    void playAt(idx + 1, session);
  } else audio.currentTime = t;
}

function setRate(nextRaw: number) {
  const next = snapRate(nextRaw);
  useListen.setState({ rate: next });
  applyRate();
  // The device voice takes its speed when a passage starts: say the current one again at the new speed.
  if (speech && useListen.getState().status === "playing") {
    const s = ++session;
    speechSynthesis.cancel();
    void playAt(idx, s);
  } else if (speech && useListen.getState().status === "paused" && !speakOnPlay) {
    // Paused mid-passage: resuming would carry on at the old speed, so speak it afresh when play is pressed.
    speechSynthesis.cancel();
    speakOnPlay = true;
  }
  try {
    localStorage.setItem(RATE_KEY, String(next));
  } catch {}
}

/* ---------------- the controls ---------------- */

/** Start reading from the paragraph cursor when it is on screen, otherwise from the first paragraph in view. */
function startFromView(ix: DocIndex, from: string | null) {
  const cursor = useStore.getState().cursor;
  const r = cursor ? blockEl(cursor)?.getBoundingClientRect() : null;
  startListening(ix, r && r.bottom > 0 && r.top < window.innerHeight ? cursor : from);
}

/** In the top bar, only when Listen is on in settings. Starts from the paragraph you are on. */
export function ListenButton({ from }: { from: () => string | null }) {
  const { ix } = useReader();
  const on = useStore((s) => s.settings.listen);
  const status = useListen((s) => s.status);
  if (!on) return null;
  const active = status !== "idle";
  return (
    <button
      type="button"
      className={`${barBtn} ${active ? "bg-sunk text-ink" : ""}`}
      aria-label={active ? "Stop reading aloud" : "Read aloud from here"}
      aria-pressed={active}
      data-tip={active ? "Stop reading aloud" : "Read aloud from here"}
      onClick={() => (active ? stopListening() : startFromView(ix, from()))}
    >
      <Headphones size={16} strokeWidth={1.8} />
    </button>
  );
}

/** In the reader's top bar: straight to the Listening shelf (downloads, progress, where you are). */
export function ListenShelfLink() {
  const on = useStore((s) => s.settings.listen);
  if (!on) return null;
  return (
    // Under 400px the top bar is full: the shelf is one tap away in the player's menu instead.
    <span className="hidden sm:block">
      <Link href="/listen" className={barBtn} aria-label="Listening shelf" data-tip="Listening shelf">
        <AudioLines size={16} strokeWidth={1.8} />
      </Link>
    </span>
  );
}

/** A play button that stays put beside the question box on desktop (or above-right on narrow screens) while nothing is being read. */
export function ListenFab({ from }: { from: () => string | null }) {
  const { ix } = useReader();
  const on = useStore((s) => s.settings.listen);
  const status = useListen((s) => s.status);
  const focusMode = useStore((s) => s.focusMode);
  const notebookOpen = useStore((s) => s.notebookOpen);
  if (!on || status !== "idle" || focusMode || notebookOpen) return null;
  return (
    <button
      type="button"
      onClick={() => startFromView(ix, from())}
      aria-label="Read aloud from here"
      data-tip="Read aloud from here"
      className="lfab fixed bottom-[calc(var(--dock-b)+8px)] right-3 z-[44] grid size-12 place-items-center rounded-full bg-[var(--rubric)] text-rubric-fg shadow-pop transition-transform active:scale-90 sm:right-5 min-[1080px]:bottom-[max(1.5rem,calc(env(safe-area-inset-bottom)+18px))] min-[1080px]:left-[calc(50%+var(--col-x,0px)+min(var(--m,38rem)/2,19rem)+14px)] min-[1080px]:right-auto"
      style={{ animation: "rise 0.35s var(--ease-out) both" }}
    >
      <Play size={18} fill="currentColor" strokeWidth={0} className="translate-x-px" />
    </button>
  );
}

/** A short chapter label for the nearest heading above a block ("Ch. VIII", or the heading cut short). */
export function chapterOf(ix: DocIndex, block: string | null): string | null {
  const from = block ? ix.order.get(block) : undefined;
  if (from === undefined) return null;
  for (let i = from; i >= 0; i--) {
    const b = ix.article.blocks[i];
    if (b.type !== "h2" && b.type !== "h3") continue;
    const t = blockText(b).replace(/\s+/g, " ").trim();
    if (!t) continue;
    const m = t.match(/^(?:chapter|ch\.?)\s+([\w.]+)/i);
    if (m) return `Ch. ${m[1].replace(/[.:]+$/, "")}`;
    return t.length > 28 ? `${t.slice(0, 27).trimEnd()}…` : t;
  }
  return null;
}

/** While the voice is reading: a small bar just above the question box, and the cursor on the paragraph being read. */
export function ListenBar() {
  const { ix, jumpToBlock, ensureBlock } = useReader();
  const { status, block, off, rate, error, note, ready, total } = useListen();
  const setProgress = useStore((s) => s.setProgress);
  const active = status !== "idle";

  // Local add-on: while reading, press and hold a sentence to read on from there.
  // The sentence lights up after a moment; at HOLD_MS a small menu asks. Moving or letting go early cancels.
  const [hold, setHold] = useState<Hold | null>(null);
  useEffect(() => {
    if (!active) return;
    let timer = 0;
    let lit = 0;
    let start: { x: number; y: number } | null = null;
    const cancel = () => {
      clearTimeout(timer);
      clearTimeout(lit);
      start = null;
      if (!useHoldOpen()) clearLit();
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || e.pointerType === "touch" || pickOn || useHoldOpen()) return;
      const t = e.target as HTMLElement;
      if (t.closest("a,button,input,textarea,select,[role=dialog],[role=menu],[role=region],[role=listbox]")) return;
      const el = t.closest<HTMLElement>(".prose-read [data-block]");
      if (!el?.dataset.block) return;
      const found = sentenceAt(e.clientX, e.clientY, el);
      if (!found) return;
      start = { x: e.clientX, y: e.clientY };
      const block = el.dataset.block;
      lit = window.setTimeout(() => light(found.range), 350);
      timer = window.setTimeout(() => {
        light(found.range);
        window.getSelection()?.removeAllRanges();
        const r = found.range.getBoundingClientRect();
        setHold({ block, text: found.snip ?? "", x: start?.x ?? r.left, y: r.top });
        start = null;
      }, HOLD_MS);
    };
    const move = (e: PointerEvent) => {
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancel();
    };
    // Long-pressing text on a phone opens the system menu; not while a hold is under way.
    const menu = (e: Event) => start && e.preventDefault();
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", cancel, true);
    document.addEventListener("pointercancel", cancel, true);
    document.addEventListener("scroll", cancel, true);
    document.addEventListener("contextmenu", menu, true);
    return () => {
      cancel();
      clearLit();
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", cancel, true);
      document.removeEventListener("pointercancel", cancel, true);
      document.removeEventListener("scroll", cancel, true);
      document.removeEventListener("contextmenu", menu, true);
    };
  }, [active, ix]);
  holdOpen = hold !== null;

  // Local add-on: pick mode. Turn it on from the bar, then tap (or click) any sentence to read from there.
  // A plain tap never starts the phone's own text selection, and nothing restarts by accident outside this mode.
  const [picking, setPicking] = useState(false);
  pickOn = picking;
  // Stopping, or an error, ends pick mode, so it can't come back on its own next time.
  useEffect(() => {
    if (!active || status === "error") setPicking(false);
  }, [active, status]);
  useEffect(() => {
    if (!picking || !active) return;
    const pick = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("[data-listen-bar]")) return;
      // Outside the text: leave pick mode and let the click do what it does.
      if (!t.closest(".prose-read")) return setPicking(false);
      e.preventDefault();
      e.stopPropagation();
      const el = t.closest<HTMLElement>(".prose-read [data-block]");
      const text = el?.querySelector<HTMLElement>(".blk-text") ?? el;
      const found = el?.dataset.block && text ? sentenceAt(e.clientX, e.clientY, text) : null;
      setPicking(false);
      if (!found || !el?.dataset.block) return;
      light(found.range);
      window.setTimeout(clearLit, 1200);
      window.getSelection()?.removeAllRanges();
      startListening(ix, el.dataset.block, undefined, found.start);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), setPicking(false));
    document.addEventListener("click", pick, true);
    document.addEventListener("keydown", esc, true);
    document.documentElement.classList.add("gloss-picking");
    return () => {
      document.removeEventListener("click", pick, true);
      document.removeEventListener("keydown", esc, true);
      document.documentElement.classList.remove("gloss-picking");
    };
  }, [picking, active, ix]);
  useEffect(() => {
    if (!hold) return;
    const away = (e: PointerEvent) => !(e.target as HTMLElement).closest("[data-hold-menu]") && closeHold();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), closeHold());
    const closeHold = () => {
      setHold(null);
      clearLit();
    };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", esc, true);
    document.addEventListener("scroll", closeHold, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", esc, true);
      document.removeEventListener("scroll", closeHold, true);
    };
  }, [hold]);
  const readFrom = (fromSentence: boolean) => {
    if (!hold) return;
    setHold(null);
    clearLit();
    startListening(ix, hold.block, fromSentence && hold.text ? hold.text : undefined);
  };
  const on = useStore((s) => s.settings.listen);
  const notebookOpen = useStore((s) => s.notebookOpen);
  const setUI = useStore((s) => s.setUI);

  // Local add-on: arriving from the Listen shelf (?listen or ?listen=<block>): start reading there.
  useEffect(() => {
    const u = new URL(location.href);
    if (!u.searchParams.has("listen")) return;
    // After this render's other effects (a remount would otherwise stop it straight away).
    const t = setTimeout(() => {
      const p = useStore.getState().progress[ix.article.id];
      const param = u.searchParams.get("listen");
      // ?listen=<block>&off=<n> starts at that character of the block; ?listen alone carries on from the saved place; ?listen=start from the top.
      const from = param === "start" ? null : param || p?.block || null;
      const offParam = u.searchParams.get("off");
      const at = offParam !== null && Number.isFinite(Number(offParam)) ? Number(offParam) : !param ? p?.off : undefined;
      u.searchParams.delete("listen");
      u.searchParams.delete("off");
      history.replaceState(history.state, "", u.toString());
      startListening(ix, from, undefined, at);
    }, 300);
    return () => clearTimeout(t);
  }, [ix]);

  // Leaving the text, or switching Listen off, stops the voice.
  // Only leaving the book stops the voice: a new reading of the same text (the rest of a long PDF, the model pass, a
  // re-format) is swapped in under it (replanListening).
  const bookId_ = ix.article.id;
  useEffect(() => () => stopAll(), [bookId_]);
  useEffect(() => replanListening(ix), [ix]);
  useEffect(() => {
    if (!on) stopListening();
  }, [on]);

  // The paragraph being read carries the cursor bar. The page follows the word line by line (follow.ts), not paragraph by paragraph.
  useEffect(() => {
    if (!block) return;
    // Behind a locked screen the page can't scroll after the voice (no frames), so moving the reader's window
    // to the voice would leave the screen over an empty spacer: a blank page on unlock. It catches up below instead.
    if (!useFollow.getState().away && document.visibilityState === "visible") ensureBlock(block);
    setUI({ cursor: block });
    // The place being read is the reading position too, so another device opens here.
    const at = ix.order.get(block);
    if (at !== undefined) setProgress(ix.article.id, { block, pct: partialPct(Math.min(0.999, at / Math.max(1, ix.article.blocks.length)), ix.article.importState), at: Date.now(), ...(off !== undefined ? { off } : {}) });
  }, [block, off, setUI, setProgress, ix, ensureBlock]);

  // Screen back on while the voice is reading and the page was following it when the screen went off:
  // take the page to the voice. A page the reader had taken elsewhere (scrolled, Contents, a note) stays put.
  useEffect(() => {
    let wasFollowing = false;
    const onVisible = () => {
      const st = useListen.getState();
      const reading = isReading(st.status);
      if (document.visibilityState !== "visible") {
        wasFollowing = reading && following() && !useFollow.getState().away;
        return;
      }
      const go = wasFollowing;
      wasFollowing = false;
      if (!go || !reading || !st.block || holdOpen || pickOn) return;
      const at = st.block;
      returnToReading(() => jumpToBlock(at, { flash: false }));
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [jumpToBlock]);

  // Pausing or stopping saves the exact word, not where the last few seconds' write left off.
  useEffect(
    () =>
      useListen.subscribe((st, prev) => {
        if (st.status === prev.status || isReading(st.status) || prev.status === "idle" || !wordPos) return;
        const at = ix.order.get(wordPos.block);
        if (at !== undefined) setProgress(ix.article.id, { block: wordPos.block, pct: partialPct(Math.min(0.999, at / Math.max(1, ix.article.blocks.length)), ix.article.importState), at: Date.now(), off: wordPos.off });
      }),
    [ix, setProgress],
  );
  const away = useFollow((s) => s.away);
  const worn = useWear(ix.article.id);
  const chapter = useMemo(() => chapterOf(ix, block), [ix, block]);
  /** Contents only opens for a text with headings (see Contents.tsx). */
  const hasContents = useMemo(() => ix.article.blocks.filter((b) => (b.type === "h2" || b.type === "h3") && blockText(b).trim()).length > 1, [ix]);

  if (status === "idle") return null;
  const n = block ? ix.numbers.get(block) : undefined;
  const paras = ix.byNumber.size;

  return (
    <>
    {hold && (
      <div
        data-hold-menu
        role="menu"
        aria-label="Read aloud from here"
        className="fixed z-[60] flex -translate-x-1/2 -translate-y-full gap-1 rounded-full bg-lens p-1 text-lens-fg shadow-pop ring-1 ring-black/5"
        style={{ left: Math.min(Math.max(hold.x, 130), window.innerWidth - 130), top: Math.max(hold.y - 8, 56), animation: "rise 0.2s var(--ease-out) both" }}
      >
        <button type="button" role="menuitem" onClick={() => readFrom(true)} className="h-9 rounded-full bg-[var(--rubric)] px-3.5 text-[13px] font-medium text-rubric-fg">
          Read from here
        </button>
        <button type="button" role="menuitem" onClick={() => readFrom(false)} className="h-9 rounded-full px-3 text-[13px] transition-colors hover:bg-lens-hover">
          From ¶ start
        </button>
      </div>
    )}
    <div
      role="region"
      data-listen-bar
      aria-label="Reading aloud"
      inert={notebookOpen || undefined}
      aria-hidden={notebookOpen || undefined}
      className={`lbar ${worn.className} fixed inset-x-2 bottom-[var(--dock-b)] z-[46] mx-auto max-w-[560px] rounded-[26px] bg-lens px-2 pb-2 pt-1.5 text-lens-fg shadow-pop ring-1 ring-black/5 sm:w-max sm:max-w-[min(660px,calc(100vw-24px))] sm:rounded-full sm:px-2 sm:py-1.5 ${notebookOpen ? "pointer-events-none opacity-0" : ""}`}
      style={{ ...worn.style, animation: "rise 0.35s var(--ease-out) backwards" }}
    >
      <span className="sr-only" aria-live="polite">
        {status === "waiting" ? WAIT_NOTE : status === "loading" ? "Loading the voice" : status === "paused" ? "Paused" : status === "playing" ? "Reading aloud" : ""}
      </span>
      {total ? (
        <span className="pointer-events-none absolute inset-x-6 bottom-[3px] h-[2px] overflow-hidden rounded-full bg-lens-fg/10" title={`Recorded ${ready ?? 0} of ${total} clips`}>
          <span className="block h-full rounded-full bg-[var(--rubric)] transition-[width] duration-500" style={{ width: `${Math.round(((ready ?? 0) / total) * 100)}%` }} />
        </span>
      ) : null}
      {picking && (
        <span className="absolute bottom-full left-1/2 mb-2 -translate-x-1/2 whitespace-nowrap rounded-full bg-[var(--rubric)] px-3 py-1 text-[12px] font-medium text-rubric-fg shadow-pop">
          Tap a sentence to read from there
        </span>
      )}
      {away && status !== "error" && (
        <button
          type="button"
          onClick={() => returnToReading(() => block && jumpToBlock(block, { flash: false }))}
          className={`absolute bottom-full left-1/2 flex h-11 -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--rubric)] px-4 text-[13px] font-medium text-rubric-fg shadow-pop transition-transform active:scale-95 ${note || picking ? "mb-14" : "mb-2"}`}
          style={{ animation: "rise 0.25s var(--ease-out) both" }}
        >
          {away === "up" ? <ArrowUp size={15} strokeWidth={2.2} /> : <ArrowDown size={15} strokeWidth={2.2} />}
          Back to where it&rsquo;s reading
        </button>
      )}
      {(note || status === "waiting") && !picking && (
        <span role="status" className="absolute bottom-full left-1/2 mb-2 w-max max-w-[calc(100vw-32px)] -translate-x-1/2 whitespace-normal rounded-2xl bg-lens px-3 py-1 text-center text-[12px] text-lens-mute shadow-pop">{note ?? WAIT_NOTE}</span>
      )}

      {/* Left: where it is. Tapping it opens Contents centred on the current chapter. */}
      <div className="lbar-pos flex min-w-0 items-center">
        {status === "error" ? (
          <span className="min-w-0 truncate px-2 text-[13px]" title={error}>
            {error}
          </span>
        ) : (
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event("gloss:contents"))}
            disabled={!hasContents}
            className="flex h-9 max-w-full min-w-0 flex-1 items-center justify-start rounded-full px-2.5 text-left text-[12.5px] tabular-nums text-lens-mute transition-colors hover:bg-lens-hover hover:text-lens-fg sm:flex-none sm:text-[13px] [@media(pointer:coarse)]:h-11"
            aria-label={n ? `${chapter ? `${chapter}, ` : ""}paragraph ${n}.${hasContents ? " Open contents." : ""}` : "Open contents"}
            data-tip={hasContents ? "Contents" : undefined}
          >
            <span className="min-w-0 truncate">
              {chapter ? `${chapter} · ` : ""}
              {n ? `¶${n}` : "Reading"}
              {n && <span className="opacity-60 max-sm:hidden"> of {paras}</span>}
            </span>
          </button>
        )}
      </div>

      {/* Middle: Contents (mobile left), rewind/play/forward, Ask AI (mobile right). */}
        <div className="lbar-tr flex items-center justify-between px-1 pt-0.5 sm:justify-center sm:gap-1.5 sm:px-0 sm:pt-0">
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event("gloss:contents"))}
            aria-label="Contents"
            data-tip="Chapters"
            className={`grid size-11 shrink-0 place-items-center rounded-full text-lens-mute transition-colors hover:bg-lens-hover hover:text-lens-fg sm:hidden ${hasContents ? "" : "invisible"}`}
          >
            <ListTree size={19} strokeWidth={1.8} />
          </button>
          <div className="flex items-center justify-center gap-3 sm:gap-1.5">
            {status !== "error" ? (
              <button type="button" onClick={() => skip(-10)} aria-label="Back 10 seconds" data-tip="Back 10s" className="grid size-11 shrink-0 place-items-center rounded-full text-lens-mute transition-colors hover:bg-lens-hover hover:text-lens-fg sm:size-9">
                <RotateCcw size={19} strokeWidth={1.8} />
              </button>
            ) : (
              <span className="size-11 shrink-0 sm:size-9" aria-hidden />
            )}
            <button
              type="button"
              onClick={toggleListening}
              aria-label={isReading(status) ? "Pause" : status === "error" ? "Try again" : "Play"}
              className="grid size-14 shrink-0 place-items-center rounded-full bg-[var(--rubric)] text-rubric-fg transition-transform active:scale-90 sm:size-11"
            >
              {status === "loading" || status === "waiting" ? (
                <LoaderCircle size={22} className="animate-spin" />
              ) : status === "playing" ? (
                <Pause size={21} fill="currentColor" strokeWidth={0} />
              ) : (
                <Play size={21} fill="currentColor" strokeWidth={0} className="translate-x-px" />
              )}
            </button>
            {status !== "error" ? (
              <button type="button" onClick={() => skip(10)} aria-label="Forward 10 seconds" data-tip="Forward 10s" className="grid size-11 shrink-0 place-items-center rounded-full text-lens-mute transition-colors hover:bg-lens-hover hover:text-lens-fg sm:size-9">
                <RotateCw size={19} strokeWidth={1.8} />
              </button>
            ) : (
              <span className="size-11 shrink-0 sm:size-9" aria-hidden />
            )}
          </div>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event("gloss:ask"))}
            aria-label="Ask AI"
            data-tip="Ask about the whole text"
            className="grid size-11 shrink-0 place-items-center rounded-full text-lens-mute transition-colors hover:bg-lens-hover hover:text-lens-fg sm:hidden"
          >
            <Sparkles size={19} strokeWidth={1.8} />
          </button>
        </div>

      {/* Speed and sleep: evenly spaced right alongside More and Stop on mobile. */}
        <div className="lbar-mid flex items-center justify-end gap-1">
          <SpeedButton rate={rate} onCommit={setRate} />
          <SleepTimerButton chapterAnchor={currentChapterAnchor} />
        </div>

      {/* Right: pick + voice (inline on desktop, overflow menu on phone), and stop. */}
      <div className="lbar-sec flex items-center justify-end gap-1">
        {status !== "error" && (
          <button
            type="button"
            onClick={() => setPicking((p) => !p)}
            aria-pressed={picking}
            aria-label={picking ? "Cancel picking" : "Pick a sentence to read from"}
            data-tip="Pick where to read from"
            className={`hidden size-9 shrink-0 place-items-center rounded-full transition-colors hover:bg-lens-hover hover:text-lens-fg sm:grid ${picking ? "bg-[var(--rubric)] text-rubric-fg" : "text-lens-mute"}`}
          >
            <MousePointerClick size={16} strokeWidth={1.8} />
          </button>
        )}
        <div className="hidden sm:block">
          <VoicePicker />
        </div>
        <PlayerMoreMenu canPick={status !== "error"} picking={picking} onTogglePick={() => setPicking((p) => !p)} />
        <button type="button" onClick={stopListening} aria-label="Stop reading aloud" data-tip="Stop" className="grid size-11 shrink-0 place-items-center rounded-full text-lens-mute transition-colors hover:bg-lens-hover hover:text-lens-fg sm:size-9">
          <Square size={14} fill="currentColor" strokeWidth={0} />
        </button>
      </div>
    </div>
    </>
  );
}

/** How long a press must last before "Read from here" is offered. */
const HOLD_MS = 2000;
type Hold = { block: string; text: string; x: number; y: number };
let holdOpen = false;
/** Pick mode is on: the mouse hold stays out of the way. */
let pickOn = false;
const useHoldOpen = () => holdOpen;

/** The pressed sentence lights up (CSS Custom Highlight API; skipped where unsupported). */
type HighlightApi = { highlights?: Map<string, unknown> };
export function light(range: Range) {
  const css = CSS as unknown as HighlightApi;
  const H = (window as unknown as { Highlight?: new (r: Range) => unknown }).Highlight;
  if (css.highlights && H) css.highlights.set("gloss-listen", new H(range));
}
export function clearLit() {
  (CSS as unknown as HighlightApi).highlights?.delete("gloss-listen");
}

/** The sentence that holds a character offset: where it starts and ends in the text. */
export function sentenceBounds(full: string, at: number): { start: number; end: number } {
  let start = 0;
  let end = full.length;
  for (const m of full.matchAll(/[.!?]["'”’)\]]*\s+/g)) {
    const e = (m.index ?? 0) + m[0].length;
    if (e <= at) start = e;
    else {
      end = e;
      break;
    }
  }
  return { start, end };
}

/** Light the sentence at a character offset of a block (its first sentence when there is none). False if it isn't on the page. */
export function lightAt(block: string, off = 0): boolean {
  const root = blockEl(block);
  const el = root?.querySelector<HTMLElement>(".blk-text") ?? root;
  if (!el) return false;
  const { start, end } = sentenceBounds(el.textContent ?? "", off);
  const a = pointAt(el, start);
  const b = pointAt(el, end);
  if (!a || !b) return false;
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  light(range);
  return true;
}

/** The sentence under a point: its range (to light it) and its opening words (to start reading there). */
function sentenceAt(x: number, y: number, el: HTMLElement): { range: Range; snip?: string; start: number } | null {
  type CaretDoc = Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  const d = document as CaretDoc;
  let node: Node | null = null;
  let offset = 0;
  if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y);
    if (p) [node, offset] = [p.offsetNode, p.offset];
  } else if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y);
    if (r) [node, offset] = [r.startContainer, r.startOffset];
  }
  if (!node || !el.contains(node)) return null;
  const full = el.textContent ?? "";
  const pre = document.createRange();
  pre.selectNodeContents(el);
  pre.setEnd(node, offset);
  const at = pre.toString().length;
  const ends = /[.!?]["'”’)\]]*\s+/g;
  let start = 0;
  let end = full.length;
  for (const m of full.matchAll(ends)) {
    const e = (m.index ?? 0) + m[0].length;
    if (e <= at) start = e;
    else {
      end = e;
      break;
    }
  }
  const range = document.createRange();
  const a = pointAt(el, start);
  const b = pointAt(el, end);
  if (!a || !b) return null;
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  const snip = full.slice(start, start + 30).trim();
  return { range, snip: start > 0 && snip.length >= 8 ? snip : undefined, start };
}

type BrowserVoice = { id: string; label: string };

function useBrowserVoices(): BrowserVoice[] {
  const [list, setList] = useState<BrowserVoice[]>([]);
  useEffect(() => {
    if (typeof speechSynthesis === "undefined") return;
    const load = () =>
      setList(
        speechSynthesis
          .getVoices()
          .filter((v) => v.lang.toLowerCase().startsWith("en"))
          .map((v) => ({ id: v.voiceURI, label: `${v.name.replace(/^Microsoft |^Google /, "")}${v.localService ? "" : " (online)"}` })),
      );
    load();
    speechSynthesis.addEventListener("voiceschanged", load);
    return () => speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);
  return list;
}

/** Compact mobile overflow menu holding Pick + Voice + Listening shelf + Drive so Speed and Sleep have room. */
function PlayerMoreMenu({ canPick, picking, onTogglePick }: { canPick: boolean; picking: boolean; onTogglePick: () => void }) {
  const { ix } = useReader();
  const voice = useListen((s) => s.voice);
  const standIn = useListen((s) => s.device);
  const [open, setOpen] = useState(false);
  const device = useBrowserVoices();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), setOpen(false));
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);

  const ownKey = useOwnKey((s) => Boolean(s.key));
  const groups: { title: string; items: VoiceChoice[] }[] = [
    { title: "Your audiobook (synced)", items: [AUDIOBOOK_VOICE] },
    { title: "Edge Neural (free, no limit)", items: EDGE_VOICES },
    { title: ownKey ? "Fish Audio (uses your daily requests)" : "Fish Audio (free)", items: FISH_VOICES },
    { title: ownKey ? "HeyGen (uses your daily requests)" : "HeyGen (free)", items: HEYGEN_VOICES },
    { title: "This device (offline)", items: device.map((d) => ({ engine: "browser" as const, id: d.id, label: d.label })) },
  ];
  const same = (a: VoiceChoice, b: VoiceChoice) => a.engine === b.engine && a.id === b.id;

  return (
    <div ref={ref} className="sm:hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More playback options (${standIn ? "Device" : voice.label})`}
        className={`grid size-11 shrink-0 place-items-center rounded-full transition-colors hover:bg-lens-hover hover:text-lens-fg ${picking ? "bg-[var(--rubric)] text-rubric-fg" : "text-lens-mute"}`}
      >
        <MoreHorizontal size={18} strokeWidth={2} />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Playback options"
          className="absolute bottom-full right-0 mb-2 max-h-[min(440px,62vh)] w-[min(280px,calc(100vw-24px))] overflow-y-auto rounded-2xl bg-lens p-1.5 text-lens-fg shadow-pop ring-1 ring-black/5"
        >
          {canPick && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onTogglePick();
              }}
              className={`mb-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-2.5 text-left text-[13.5px] transition-colors hover:bg-lens-hover ${picking ? "bg-[var(--rubric)] text-rubric-fg" : "text-lens-fg"}`}
            >
              <MousePointerClick size={15} strokeWidth={1.8} />
              {picking ? "Cancel picking sentence" : "Pick a sentence to read from"}
            </button>
          )}
          <Link href="/listen" onClick={() => setOpen(false)} className="mb-1 flex items-center gap-2 border-b border-lens-fg/10 px-2.5 pb-2.5 pt-2 text-[13px] text-lens-mute hover:text-lens-fg">
            <AudioLines size={15} /> Listening shelf
          </Link>
          {groups.map((g) =>
            g.items.length ? (
              <div key={g.title} className="py-1">
                <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-lens-mute">{g.title}</div>
                {g.items.map((v) => (
                  <button
                    key={`${v.engine}:${v.id}`}
                    type="button"
                    role="menuitemradio"
                    aria-checked={same(v, voice)}
                    onClick={() => {
                      setOpen(false);
                      chooseVoice(v, ix);
                    }}
                    className={`block w-full truncate rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors hover:bg-lens-hover ${same(v, voice) ? "bg-lens-hover font-medium" : ""}`}
                  >
                    {v.label}
                  </button>
                ))}
              </div>
            ) : null,
          )}
          <DriveRow />
        </div>
      )}
    </div>
  );
}

/** Local add-on: the voice menu in the Listen bar. Picking one carries on from the paragraph being read. */
function VoicePicker() {
  const { ix } = useReader();
  const voice = useListen((s) => s.voice);
  const standIn = useListen((s) => s.device);
  const [open, setOpen] = useState(false);
  const device = useBrowserVoices();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), setOpen(false));
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);

  const ownKey = useOwnKey((s) => Boolean(s.key));
  const groups: { title: string; items: VoiceChoice[] }[] = [
    { title: "Your audiobook (synced)", items: [AUDIOBOOK_VOICE] },
    { title: "Edge Neural (free, no limit)", items: EDGE_VOICES },
    { title: ownKey ? "Fish Audio (uses your daily requests)" : "Fish Audio (free)", items: FISH_VOICES },
    { title: ownKey ? "HeyGen (uses your daily requests)" : "HeyGen (free)", items: HEYGEN_VOICES },
    { title: "This device (offline)", items: device.map((d) => ({ engine: "browser" as const, id: d.id, label: d.label })) },
  ];
  const same = (a: VoiceChoice, b: VoiceChoice) => a.engine === b.engine && a.id === b.id;

  return (
    <div ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Voice: ${standIn ? "this device" : voice.label}. Change voice.`}
        className="flex h-9 max-w-[76px] items-center gap-0.5 rounded-full px-1.5 text-[13px] transition-colors hover:bg-lens-hover sm:max-w-[140px] sm:gap-1 sm:px-2.5"
      >
        <span className="truncate">{standIn ? "Device" : voice.label.split(",")[0]}</span>
        <ChevronDown size={13} className="shrink-0 opacity-70" />
      </button>
      {open && (
        <div
          role="listbox"
          aria-label="Voices"
          className="absolute bottom-full right-0 mb-2 max-h-[min(420px,60vh)] w-[min(280px,calc(100vw-24px))] overflow-y-auto rounded-2xl bg-lens p-1.5 text-lens-fg shadow-pop ring-1 ring-black/5"
        >
          <Link href="/listen" className="mb-1 flex items-center gap-2 border-b border-lens-fg/10 px-2.5 pb-2.5 pt-2 text-[13px] text-lens-mute hover:text-lens-fg">
            <AudioLines size={15} /> Listening shelf
          </Link>
          {groups.map((g) =>
            g.items.length ? (
              <div key={g.title} className="py-1">
                <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-lens-mute">{g.title}</div>
                {g.items.map((v) => (
                  <button
                    key={`${v.engine}:${v.id}`}
                    type="button"
                    role="option"
                    aria-selected={same(v, voice)}
                    onClick={() => {
                      setOpen(false);
                      chooseVoice(v, ix);
                    }}
                    className={`block w-full truncate rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors hover:bg-lens-hover ${same(v, voice) ? "bg-lens-hover font-medium" : ""}`}
                  >
                    {v.label}
                  </button>
                ))}
              </div>
            ) : null,
          )}
          <DriveRow />
        </div>
      )}
    </div>
  );
}

function DriveRow() {
  return (
    <div className="mt-1 border-t border-lens-fg/10 px-2.5 pb-1 pt-2 text-[12px] text-lens-mute">
      <DriveStatus />
    </div>
  );
}
