"use client";

/**
 * What is kept on this phone so it works with no signal: every book's text, every cover, and the
 * audio of the book being read (the clips already in Drive). Texts come down on any connection;
 * covers and audio wait for Wi-Fi unless told otherwise.
 */

import { create } from "zustand";
import { bookKeys, deleteBookAudio, keepStorage, putClip, tally } from "./audio-cache";
import { coverKey, coverKeys, saveCover } from "./covers";
import { driveBook, driveGet, driveWordsOf } from "./drive";
import { isPainted } from "./library";
import { audioBytes, bigFilesOk, clearOrder, MB, voiceIn } from "./phone-plan";
import { currentBookId, docKeys, useStore } from "./store";
import { fetchText } from "./sync";

const CONCURRENCY = 2;
const PREFS_KEY = "gloss:downloads";

export type DownloadPrefs = { wifiOnly: boolean; audio: boolean; limitMb: number };
const DEFAULTS: DownloadPrefs = { wifiOnly: true, audio: true, limitMb: 1000 };
function readPrefs(): DownloadPrefs {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<DownloadPrefs>) };
  } catch {
    return DEFAULTS;
  }
}

type OfflineBooksState = {
  online: boolean;
  ready: boolean;
  /** What is coming down right now. */
  now: "texts" | "covers" | "audio" | null;
  savedIds: Set<string>;
  failedIds: Set<string>;
  coverIds: Set<string>;
  audio: { book: string; done: number; total: number } | null;
  /** Bumped when saved audio changes, so sizes on screen are read again. */
  audioRev: number;
  prefs: DownloadPrefs;
  setPrefs: (p: Partial<DownloadPrefs>) => void;
  setOnline: (online: boolean) => void;
  refresh: () => Promise<Set<string>>;
  markSaved: (id: string) => void;
  /** Bring down whatever is missing. Safe to call any time: a run already going is asked to look again. */
  keepUp: (opts?: { retryFailed?: boolean }) => Promise<void>;
};

type Net = { type?: string; saveData?: boolean; addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void };
export const connection = (): Net | undefined => (navigator as unknown as { connection?: Net }).connection;
const bigOk = () => {
  const c = connection();
  return bigFilesOk({ online: navigator.onLine, type: c?.type, saveData: c?.saveData }, useOfflineBooks.getState().prefs.wifiOnly);
};

async function each<T>(list: T[], ok: () => boolean, fn: (x: T) => Promise<boolean | void>) {
  const queue = [...list];
  let stop = false;
  const worker = async () => {
    while (queue.length && !stop && ok()) if ((await fn(queue.shift()!)) === false) stop = true;
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}

let running = false;
let again: { retryFailed?: boolean } | null = null;
let asked = false;
/** Covers the account has no picture for: not asked about again until the app is reopened. */
const noCover = new Set<string>();

export const useOfflineBooks = create<OfflineBooksState>((set, get) => ({
  online: true,
  ready: false,
  now: null,
  savedIds: new Set<string>(),
  failedIds: new Set<string>(),
  coverIds: new Set<string>(),
  audio: null,
  audioRev: 0,
  prefs: DEFAULTS,

  setPrefs: (p) => {
    const prefs = { ...get().prefs, ...p };
    set({ prefs });
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {}
    void get().keepUp();
  },
  setOnline: (online) => set({ online }),

  refresh: async () => {
    const [savedIds, coverIds] = await Promise.all([docKeys(), coverKeys()]);
    set({ savedIds, coverIds, ready: true, prefs: readPrefs() });
    return savedIds;
  },

  markSaved: (id) => {
    set((st) => {
      if (st.savedIds.has(id) && !st.failedIds.has(id)) return st;
      const failedIds = new Set(st.failedIds);
      failedIds.delete(id);
      return { savedIds: new Set(st.savedIds).add(id), failedIds, ready: true };
    });
  },

  keepUp: async (opts) => {
    if (typeof window === "undefined") return;
    if (running) {
      again = { retryFailed: again?.retryFailed || opts?.retryFailed };
      return;
    }
    running = true;
    try {
      const have = await get().refresh();
      if (!navigator.onLine) return set({ online: false });
      set({ online: true });
      if (!asked) {
        asked = true;
        keepStorage();
      }
      const own = useStore.getState().library.filter((x) => x.origin !== "sample");
      if (opts?.retryFailed) set({ failedIds: new Set() });

      const texts = own.map((x) => x.id).filter((id) => !have.has(id) && !get().failedIds.has(id));
      if (texts.length) {
        set({ now: "texts" });
        await each(texts, () => navigator.onLine, async (id) => {
          if (await fetchText(id)) get().markSaved(id);
          else if (navigator.onLine) set((st) => ({ failedIds: new Set(st.failedIds).add(id) }));
        });
      }

      const covers = own.flatMap((x) => (isPainted(x.cover) ? [{ id: x.id, cover: x.cover, key: coverKey(x.id, x.cover) }] : [])).filter((x) => !get().coverIds.has(x.key) && !noCover.has(x.key));
      if (covers.length && bigOk()) {
        set({ now: "covers" });
        await each(covers, bigOk, async ({ id, cover, key }) => {
          const r = await saveCover(id, cover);
          if (r === "ok") set((st) => ({ coverIds: new Set(st.coverIds).add(key) }));
          else if (r === "none") noCover.add(key);
        });
      }

      await pullAudio();
    } finally {
      running = false;
      set({ now: null, audio: null });
      const next = again;
      again = null;
      if (next) void get().keepUp(next);
    }
  },
}));

/** The current book's recorded audio, from Drive to this phone. It never records anything new: that has a daily limit. */
async function pullAudio() {
  const { prefs } = useOfflineBooks.getState();
  const book = currentBookId();
  if (!prefs.audio || !book || !bigOk()) return;
  const remote = await driveBook(book).catch(() => null);
  if (!remote?.size) return;
  const v = useStore.getState().library.find((x) => x.id === book)?.listen?.voice;
  const voice = voiceIn(remote.keys(), v ? `${v.engine}:${v.id}` : null);
  const here = await bookKeys(book);
  const mine = [...remote].filter(([k]) => k.split("|")[1] === voice);
  const todo = mine.filter(([k]) => !here.has(k));
  if (!todo.length) return;
  let done = mine.length - todo.length;
  const limit = () => useOfflineBooks.getState().prefs.limitMb * MB;
  useOfflineBooks.setState({ now: "audio", audio: { book, done, total: mine.length } });
  await each(todo, () => bigOk() && useOfflineBooks.getState().prefs.audio && audioBytes(tally()) < limit(), async ([key, file]) => {
    const blob = await driveGet(file);
    if (!blob || blob.size < 1000) return;
    if (!(await putClip({ key, book, voice: voice!, blob, at: Date.now(), words: driveWordsOf(key) }))) return false;
    useOfflineBooks.setState((s) => ({ audio: { book, done: ++done, total: mine.length }, audioRev: s.audioRev + 1 }));
  });
}

let clearing: Promise<number> | null = null;
/** The phone is full: clear audio (never texts or notes), what is safe in Drive and longest unread first. The current book's audio goes only when a note needs the room. */
export function freeSpace(forNotes: boolean, need = 60 * MB): Promise<number> {
  return (clearing ??= (async () => {
    const t = tally();
    const { progress } = useStore.getState();
    const backed = new Set<string>();
    if (navigator.onLine)
      for (const b of Object.keys(t)) {
        const remote = await driveBook(b).catch(() => null);
        if (remote?.size && [...(await bookKeys(b))].every((k) => remote.has(k))) backed.add(b);
      }
    let freed = 0;
    const current = currentBookId();
    for (const b of clearOrder(t, need, { readAt: (x) => progress[x]?.at ?? 0, backed: (x) => backed.has(x), keep: current })) {
      if (b === current && !forNotes) break;
      await deleteBookAudio(b);
      freed += t[b].bytes;
    }
    if (freed) useOfflineBooks.setState((s) => ({ audioRev: s.audioRev + 1 }));
    return freed;
  })().finally(() => (clearing = null)));
}

/** True only when we know the device is offline, IndexedDB scan finished, and this book is absent. */
export function isOfflineMissing(id: string, online: boolean, ready: boolean, savedIds: Set<string>): boolean {
  return !online && ready && !savedIds.has(id);
}
