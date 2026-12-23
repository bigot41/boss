"use client";

import { create } from "zustand";
import type { Action } from "./actions";
import type { Article, BriefData } from "./article";
import { modelOf, type ModelKey, type Source, type Usage } from "./models";
import {
  fingerprint,
  forgetRemovals,
  keyOf,
  loadNotes,
  loadRemovals,
  moveNotes,
  readState,
  recordsOf,
  writeChanges,
  writeState,
  type Change,
  type Collection,
  type NoteKind,
  type OldSave,
  type Removal,
} from "./notes-db";
import { DEFAULT_SETTINGS, SETTINGS_KEY, withNewLook, type Marker, type Settings } from "./settings";

/** A point in the text: block id and a character offset into its plain text. */
export type Point = { b: string; o: number };
export type Anchor = { start: Point; end: Point; quote: string };

export type Turn = {
  role: "user" | "assistant";
  content: string;
  usage?: Usage;
  model?: string;
  modelKey?: ModelKey;
  /** The reader needs their own key to continue: free answers are spent, or there is no shared key. */
  needKey?: boolean;
  /** Looking things up on the web before the answer starts. */
  searching?: boolean;
  /** The web results this answer may cite as [1], [2]. */
  sources?: Source[];
  error?: string;
  streaming?: boolean;
};

export type Gloss = {
  id: string;
  articleId: string;
  /** Anchored to a selection... */
  anchor?: Anchor;
  /** ...or asked about the whole text from a reading position (a block id). */
  at?: string;
  action: Action;
  question?: string;
  turns: Turn[];
  createdAt: number;
};

/**
 * Where a highlight stands in the daily review: when it is next due, how many
 * times it has come round, when it was last seen, and whether it was retired.
 */
export type Review = { due: number; step: number; last: number; off?: boolean };

export type Highlight = { id: string; articleId: string; anchor: Anchor; createdAt: number; color?: Marker; note?: string; review?: Review };

export type BriefState =
  | { status: "loading" }
  | { status: "ready"; data: BriefData; usage?: Usage; modelKey?: ModelKey; at: number }
  | { status: "error"; error: string; needKey?: boolean };

export type { Settings } from "./settings";

export type LibraryItem = {
  id: string;
  title: string;
  author?: string;
  source?: string;
  words: number;
  origin: Article["origin"];
  addedAt: number;
  /** Bumped when the text itself is replaced (read more carefully), so sync sends it again. */
  rev?: number;
  /* The library: where it is shelved, and what it looks like there. */
  /** One of the library's topics (lib/library.ts); missing until it has been sorted. */
  topic?: string;
  tags?: string[];
  /** Local add-on: on the Listen shelf, read aloud in this voice (one voice per book, synced). */
  listen?: { voice: import("./voice").VoiceChoice; at: number };
  /** What the painted cover shows, written when the text is sorted. */
  scene?: string;
  dek?: string;
  year?: number;
  sourceUrl?: string;
  /** The page's own lead picture. */
  image?: string;
  /** A painted cover: a bundled one by path, or "painted:<when>" for one made for this text. */
  cover?: string;
  favorite?: boolean;
  /** When it was first read to the end. */
  finishedAt?: number;
  /** Shelved by an agent, through the Gloss MCP server. */
  addedBy?: "agent";
  /** Which connection an agent saved it through, by the name the reader gave it. */
  addedVia?: string;
};

/** `off`: character offset in the block's text (where listening was; undefined when it was read by scrolling). */
export type Progress = { block: string; pct: number; at: number; off?: number };

/** A row from the account, as the sync route sends it. `data` is null on a tombstone. */
export type RemoteRow<T> = { id: string; articleId: string; data: T | null; deleted: boolean };
export type RemoteChanges = {
  articles?: RemoteRow<LibraryItem>[];
  highlights?: RemoteRow<Highlight>[];
  glosses?: RemoteRow<Gloss>[];
  briefs?: RemoteRow<BriefState>[];
  progress?: RemoteRow<Progress>[];
};

type Persisted = {
  glosses: Record<string, Gloss[]>;
  highlights: Record<string, Highlight[]>;
  briefs: Record<string, BriefState>;
  progress: Record<string, Progress>;
  library: LibraryItem[];
};

type UI = {
  /** The shelf, the reading places and the settings are in: enough to draw any screen. */
  hydrated: boolean;
  /** Highlights, answers and briefs are in too (a moment later: they live in a database). */
  notesReady: boolean;
  /** The last note could not be written to this device. Retried on its own; shown to the reader meanwhile. */
  saveFailed: boolean;
  activeGloss: string | null;
  hoverGloss: string | null;
  enteringGloss: string | null;
  activeHighlight: string | null;
  /** Just created: its mark is drawn on rather than appearing. */
  enteringHighlight: string | null;
  notebookOpen: boolean;
  shortcutsOpen: boolean;
  focusMode: boolean;
  cursor: string | null;
  briefOpen: boolean;
  /** The passage a question is being typed about, shown while the native selection is gone. */
  pending: Anchor | null;
  /** The whole shelf, pulled up over the desk: its texts, or every highlight across them. */
  shelf: null | "texts" | "highlights";
  /** Timestamp (`Progress.at`) of the last remote progress applied per article, so an open reader can jump to it. */
  remoteProgressAt: Record<string, number>;
};

type State = Persisted &
  UI & {
    settings: Settings;
    hydrate: () => void;
    setSettings: (s: Partial<Settings>) => void;
    setUI: (u: Partial<UI>) => void;
    addGloss: (g: Gloss) => void;
    updateGloss: (articleId: string, id: string, fn: (g: Gloss) => Gloss) => void;
    removeGloss: (articleId: string, id: string) => void;
    addHighlight: (h: Highlight) => void;
    updateHighlight: (articleId: string, id: string, patch: Partial<Highlight>) => void;
    removeHighlight: (articleId: string, id: string) => void;
    setBrief: (articleId: string, b: BriefState | null) => void;
    setProgress: (articleId: string, p: Progress) => void;
    addToLibrary: (a: Article, words: number, extra?: Partial<LibraryItem>) => void;
    /** Change a shelf entry's library fields: its topic, tags, cover, favourite. */
    shelve: (id: string, patch: Partial<LibraryItem>) => void;
    removeFromLibrary: (id: string) => void;
    replaceText: (a: Article, words: number) => Promise<boolean>;
    updateText: (a: Article, words: number) => Promise<boolean>;
    applyRemote: (c: RemoteChanges) => void;
  };

/** The old single save: shelf, notes and briefs in one string. Read once to move them out, then left alone as a spare copy. */
const KEY = "gloss:v1";
const SHELF_KEY = "gloss:shelf";
const PROGRESS_KEY = "gloss:progress";
/** Set once the notes have opened from their own database: from then on the old single save is out of date. */
const OPENED_KEY = "gloss:notes-opened";
const DOC_PREFIX = "gloss:doc:";


export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export const useStore = create<State>((set, get) => ({
  glosses: {},
  highlights: {},
  briefs: {},
  progress: {},
  library: [],
  settings: DEFAULT_SETTINGS,
  hydrated: false,
  notesReady: false,
  saveFailed: false,
  activeGloss: null,
  hoverGloss: null,
  enteringGloss: null,
  activeHighlight: null,
  enteringHighlight: null,
  notebookOpen: false,
  shortcutsOpen: false,
  focusMode: false,
  cursor: null,
  briefOpen: true,
  pending: null,
  shelf: null,
  remoteProgressAt: {},

  hydrate: () => {
    if (get().hydrated) return;
    const read = <T,>(key: string): T | null => {
      try {
        const raw = localStorage.getItem(key);
        return raw === null ? null : (JSON.parse(raw) as T);
      } catch {
        return null;
      }
    };
    const shelf = read<LibraryItem[]>(SHELF_KEY);
    const progress = read<Record<string, Progress>>(PROGRESS_KEY);
    // First launch since notes got their own records: the shelf is still inside the old save.
    const old = shelf && progress ? null : read<Partial<Persisted>>(KEY);
    set({
      library: shelf ?? old?.library ?? [],
      progress: progress ?? old?.progress ?? {},
      settings: ((s) => ({ ...DEFAULT_SETTINGS, ...s, model: modelOf(s.model) }))(withNewLook(read<Partial<Settings>>(SETTINGS_KEY) ?? {})),
      hydrated: true,
    });
    if (!shelf) writeShelf();
    if (!progress) writePlaces();
    void bringNotes();
    void migrateDocs();
  },

  setSettings: (s) => {
    const settings = { ...get().settings, ...s };
    set({ settings });
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {}
  },

  setUI: (u) => set(u),

  addGloss: (g) =>
    set((st) => ({
      glosses: { ...st.glosses, [g.articleId]: [...(st.glosses[g.articleId] ?? []), g] },
      activeGloss: g.id,
      enteringGloss: g.id,
    })),

  updateGloss: (articleId, id, fn) =>
    set((st) => ({
      glosses: { ...st.glosses, [articleId]: (st.glosses[articleId] ?? []).map((g) => (g.id === id ? fn(g) : g)) },
    })),

  removeGloss: (articleId, id) =>
    set((st) => ({
      glosses: { ...st.glosses, [articleId]: (st.glosses[articleId] ?? []).filter((g) => g.id !== id) },
      activeGloss: st.activeGloss === id ? null : st.activeGloss,
      hoverGloss: st.hoverGloss === id ? null : st.hoverGloss,
    })),

  addHighlight: (h) => {
    set((st) => ({ highlights: { ...st.highlights, [h.articleId]: [...(st.highlights[h.articleId] ?? []), h] }, enteringHighlight: h.id }));
    setTimeout(() => get().enteringHighlight === h.id && set({ enteringHighlight: null }), 700);
  },

  updateHighlight: (articleId, id, patch) =>
    set((st) => ({
      highlights: { ...st.highlights, [articleId]: (st.highlights[articleId] ?? []).map((h) => (h.id === id ? { ...h, ...patch } : h)) },
    })),

  removeHighlight: (articleId, id) =>
    set((st) => ({
      highlights: { ...st.highlights, [articleId]: (st.highlights[articleId] ?? []).filter((h) => h.id !== id) },
      activeHighlight: st.activeHighlight === id ? null : st.activeHighlight,
    })),

  setBrief: (articleId, b) =>
    set((st) => {
      const briefs = { ...st.briefs };
      if (b) briefs[articleId] = b;
      else delete briefs[articleId];
      return { briefs };
    }),

  setProgress: (articleId, p) =>
    set((st) => {
      // The first time a text is read to the end, the library notes when.
      const done = p.pct >= 1 && st.library.some((x) => x.id === articleId && !x.finishedAt);
      return {
        progress: { ...st.progress, [articleId]: p },
        ...(done ? { library: st.library.map((x) => (x.id === articleId ? { ...x, finishedAt: p.at } : x)) } : {}),
      };
    }),

  addToLibrary: (a, words, extra) =>
    set((st) => {
      const year = Number(a.published?.match(/\b(1[5-9]\d\d|20\d\d)\b/)?.[1]) || undefined;
      const item: LibraryItem = {
        id: a.id,
        title: a.title,
        author: a.author,
        source: a.source,
        words,
        origin: a.origin,
        addedAt: a.addedAt ?? Date.now(),
        dek: a.dek,
        year,
        sourceUrl: a.sourceUrl,
        image: a.image,
        ...extra,
      };
      // Undefined fields are left out, so a shelf entry's JSON stays as small as it was.
      for (const k of Object.keys(item) as (keyof LibraryItem)[]) if (item[k] === undefined) delete item[k];
      return { library: [item, ...st.library.filter((x) => x.id !== a.id)] };
    }),

  shelve: (id, patch) => set((st) => ({ library: st.library.map((x) => (x.id === id ? { ...x, ...patch } : x)) })),

  removeFromLibrary: (id) => {
    void dropDoc(id);
    set((st) => ({ library: st.library.filter((x) => x.id !== id) }));
  },

  // Part of a text read again (a page swapped in by lib/upgrade.ts) where no mark is anchored:
  // the marks stay. The rev bump makes sync send the text again.
  updateText: async (a, words) => {
    if (!(await saveDoc(a))) return false;
    set((st) => ({ library: st.library.map((x) => (x.id === a.id ? { ...x, words, rev: (x.rev ?? 0) + 1 } : x)) }));
    return true;
  },

  // A new reading of the same text. Every mark is anchored to a block id and offset in the old
  // text, so highlights, glosses and the whole-text gloss go with it; the caller asks first.
  replaceText: async (a, words) => {
    if (!(await saveDoc(a))) return false;
    set((st) => {
      const rest = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== a.id)) as Record<string, T>;
      return {
        library: st.library.map((x) => (x.id === a.id ? { ...x, words, rev: (x.rev ?? 0) + 1 } : x)),
        highlights: rest(st.highlights),
        glosses: rest(st.glosses),
        briefs: rest(st.briefs),
        progress: rest(st.progress),
      };
    });
    return true;
  },

  // Changes from another device. The server's copy replaces the local one,
  // except a gloss that is still being written here.
  applyRemote: (c) => {
    fromAccount = true;
    try {
    set((st) => {
      let library = st.library;
      for (const r of c.articles ?? []) {
        library = library.filter((x) => x.id !== r.id);
        if (r.deleted || !r.data) void dropDoc(r.id);
        else library = [r.data, ...library];
      }

      const merge = <T extends { id: string; createdAt: number }>(cur: Record<string, T[]>, rows: RemoteRow<T>[] = [], keep?: (t: T) => boolean) => {
        if (!rows.length) return cur;
        const next = { ...cur };
        for (const r of rows) {
          const list = next[r.articleId] ?? [];
          const local = list.find((x) => x.id === r.id);
          if (local && keep?.(local)) continue;
          next[r.articleId] = list.filter((x) => x.id !== r.id);
          if (!r.deleted && r.data) next[r.articleId] = [...next[r.articleId], r.data].sort((a, b) => a.createdAt - b.createdAt);
        }
        return next;
      };

      const byArticle = <T,>(cur: Record<string, T>, rows: RemoteRow<T>[] = []) => {
        if (!rows.length) return cur;
        const next = { ...cur };
        for (const r of rows) {
          if (r.deleted || !r.data) delete next[r.id];
          else next[r.id] = r.data;
        }
        return next;
      };

      let remoteProgressAt = st.remoteProgressAt;
      let progress = st.progress;
      if (c.progress?.length) {
        let nextProg: Record<string, Progress> | null = null;
        let nextRemote: Record<string, number> | null = null;
        for (const r of c.progress) {
          const curMap = nextProg ?? st.progress;
          if (r.deleted || !r.data) {
            if (r.id in curMap) {
              nextProg ??= { ...st.progress };
              delete nextProg[r.id];
            }
          } else {
            const cur = curMap[r.id];
            if (!cur || (r.data.at ?? 0) > (cur.at ?? 0)) {
              nextProg ??= { ...st.progress };
              nextProg[r.id] = r.data;
              nextRemote ??= { ...st.remoteProgressAt };
              nextRemote[r.id] = r.data.at ?? Date.now();
            }
          }
        }
        if (nextProg) progress = nextProg;
        if (nextRemote) remoteProgressAt = nextRemote;
      }

      return {
        library,
        highlights: merge(st.highlights, c.highlights),
        glosses: merge(st.glosses, c.glosses, (g) => g.turns.some((t) => t.streaming)),
        briefs: byArticle(st.briefs, c.briefs),
        progress,
        remoteProgressAt,
      };
    });
    } finally {
      fromAccount = false;
    }
  },
}));

/* ---------------- saving ---------------- */

/** True while changes from the account are being put in place: those are not the reader's own deletes. */
let fromAccount = false;
/** Set when this browser has no database (some private windows): everything stays in the old single save. */
let oneSave = false;

function writeShelf() {
  try {
    localStorage.setItem(SHELF_KEY, JSON.stringify(useStore.getState().library));
  } catch (err) {
    console.warn("shelf not saved", err);
    useStore.setState({ saveFailed: true });
  }
}

function writePlaces() {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(useStore.getState().progress));
  } catch (err) {
    console.warn("reading place not saved", err);
  }
}

/** Deletes the reader made that the account has not confirmed yet. */
const removals = new Map<string, Removal>();
export const pendingRemovals = (): ReadonlyMap<string, Removal> => removals;
export async function settleRemovals(sent: Removal[]) {
  // Only the very deletes that were sent: the same thing deleted again since keeps its newer record.
  const keys = sent.filter((r) => removals.get(keyOf(r.c, r.id))?.at === r.at).map((r) => keyOf(r.c, r.id));
  for (const k of keys) removals.delete(k);
  if (!oneSave) await forgetRemovals(keys);
}

let markReady: () => void;
const ready = new Promise<void>((r) => (markReady = r));
/** Resolves once every saved note is in the store. Wait for it before deciding a text has no notes. */
export const notesReady = () => {
  useStore.getState().hydrate();
  return ready;
};

type OldBlob = OldSave & { library?: LibraryItem[] };
type Moved = { print: string; at: number; ids?: string[] };
/** How long the old single save stays as a spare copy. */
const KEEP_OLD_MS = 30 * 24 * 3600_000;

/** Take what the old single save holds that isn't here yet, checking every note made it across. */
async function takeOldSave(raw: string, before?: Moved) {
  const old = JSON.parse(raw) as OldBlob;
  const ids = [...recordsOf(old).map((r) => keyOf(r.c, r.id)), ...(old.library ?? []).map((x) => keyOf("articles", x.id))];
  // Moved over before and gone since: the reader deleted it.
  const known = new Set(before?.ids);
  await moveNotes(old, known);
  const st = useStore.getState();
  const have = new Set(st.library.map((x) => x.id));
  const missed = (old.library ?? []).filter((x) => !have.has(x.id) && !removals.has(keyOf("articles", x.id)) && !known.has(keyOf("articles", x.id)));
  if (missed.length) useStore.setState({ library: [...st.library, ...missed] });
  await writeState("moved", { print: fingerprint(raw), at: Date.now(), ids: [...new Set([...known, ...ids])] } satisfies Moved);
}

async function bringNotes() {
  let raw: string | null = null;
  let opened = false;
  try {
    raw = localStorage.getItem(KEY);
    opened = localStorage.getItem(OPENED_KEY) !== null;
  } catch {}
  let saved: { highlights: Record<string, unknown[]>; glosses: Record<string, unknown[]>; briefs: Record<string, unknown> };
  let late = false;
  try {
    // A phone that is short of memory can refuse the first try.
    const gone = await loadRemovals().catch(() => new Promise((r) => setTimeout(r, 400)).then(loadRemovals));
    for (const r of gone) if (!removals.has(keyOf(r.c, r.id))) removals.set(keyOf(r.c, r.id), r);
    const moved = await readState<Moved>("moved");
    if (raw && !moved) await takeOldSave(raw);
    else late = Boolean(raw && moved);
    saved = await loadNotes();
    try {
      localStorage.setItem(OPENED_KEY, "1");
    } catch {}
  } catch (err) {
    if (opened) {
      // They are there, this phone just can't open them now. The old save is out of date: say so, wait and try again.
      console.warn("notes did not open, will try again", err);
      useStore.setState({ saveFailed: true });
      setTimeout(() => void bringNotes(), 4000);
      return;
    }
    // No database, or a note that did not copy cleanly: carry on from the old save, which is untouched.
    console.warn("notes stay in the old save", err);
    oneSave = true;
    const old = raw ? (JSON.parse(raw) as OldBlob) : {};
    saved = { highlights: old.highlights ?? {}, glosses: old.glosses ?? {}, briefs: old.briefs ?? {} };
  }

  // A reload mid-answer leaves a dangling stream: mark it, never spin forever.
  for (const list of Object.values(saved.glosses as Record<string, Gloss[]>))
    for (const g of list)
      for (const t of g.turns)
        if (t.streaming) {
          t.streaming = false;
          if (!t.content) t.error = "Interrupted. Ask again to retry.";
        }

  const join = <T extends { id: string }>(old: Record<string, T[]>, now: Record<string, T[]>) => {
    const out = { ...old };
    // Anything written in the moment before the saved notes arrived stays, on top of them.
    for (const [aid, list] of Object.entries(now)) out[aid] = [...(old[aid] ?? []).filter((x) => !list.some((y) => y.id === x.id)), ...list];
    return out;
  };
  loading = true;
  useStore.setState((st) => ({
    highlights: join(saved.highlights as Record<string, Highlight[]>, st.highlights),
    glosses: join(saved.glosses as Record<string, Gloss[]>, st.glosses),
    briefs: { ...Object.fromEntries(Object.entries(saved.briefs as Record<string, BriefState>).filter(([, b]) => b.status === "ready")), ...st.briefs },
    notesReady: true,
    saveFailed: false,
  }));
  loading = false;
  markReady();

  if (late) setTimeout(() => void checkOldSave().catch(() => {}), 5000);
}

/** A page of the previous release, left open somewhere, may still write to the old save: pick up what it added. Later, clear it. */
async function checkOldSave() {
  const raw = localStorage.getItem(KEY);
  const moved = await readState<Moved>("moved");
  if (!raw || !moved) return;
  if (fingerprint(raw) !== moved.print) {
    await takeOldSave(raw, moved);
    const saved = await loadNotes();
    const fresh = <T extends { id: string }>(cur: Record<string, T[]>, all: Record<string, unknown[]>, c: NoteKind) =>
      Object.fromEntries(
        [...new Set([...Object.keys(cur), ...Object.keys(all)])].map((aid) => {
          const list = cur[aid] ?? [];
          const add = ((all[aid] ?? []) as T[]).filter((x) => !list.some((y) => y.id === x.id) && !removals.has(keyOf(c, x.id)));
          return [aid, add.length ? [...list, ...add] : list];
        })
      );
    loading = true;
    useStore.setState((st) => ({ highlights: fresh(st.highlights, saved.highlights, "highlights"), glosses: fresh(st.glosses, saved.glosses, "glosses") }));
    loading = false;
  } else if (Date.now() - moved.at > KEEP_OLD_MS) localStorage.removeItem(KEY);
}

/** True while saved notes are being put into the store: loading is not a change. */
let loading = false;

if (typeof window !== "undefined") {
  /* Notes: each change is written straight away as its own record. An answer still being written is saved about once a second. */
  let waiting = new Map<string, Change>();
  let soon = false;
  let slow: ReturnType<typeof setTimeout> | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let writing: Promise<void> = Promise.resolve();

  const flushNotes = () => {
    soon = false;
    if (slow) clearTimeout(slow);
    slow = null;
    if (oneSave) {
      waiting.clear();
      return writeOneSave();
    }
    if (!waiting.size) return;
    const batch = waiting;
    waiting = new Map();
    writing = writing
      .then(() => writeChanges(batch))
      .then(
        () => void (useStore.getState().saveFailed && !waiting.size && useStore.setState({ saveFailed: false })),
        (err) => {
          console.warn("notes not saved, will try again", err);
          // Put them back under anything newer, and say so.
          waiting = new Map([...batch, ...waiting]);
          useStore.setState({ saveFailed: true });
          if ((err as DOMException | null)?.name === "QuotaExceededError") window.dispatchEvent(new CustomEvent("gloss:storage-full", { detail: "notes" }));
          if (retry) clearTimeout(retry);
          retry = setTimeout(flushNotes, 4000);
        }
      );
  };
  const writeOneSave = () => {
    const { glosses, highlights, briefs, library } = useStore.getState();
    try {
      localStorage.setItem(KEY, JSON.stringify({ glosses, highlights, briefs, library }));
      if (useStore.getState().saveFailed) useStore.setState({ saveFailed: false });
    } catch (err) {
      console.warn("notes not saved", err);
      if (!useStore.getState().saveFailed) useStore.setState({ saveFailed: true });
    }
  };
  const queue = (c: Collection, id: string, change: Change, later = false) => {
    const key = keyOf(c, id);
    if (change.removal) removals.set(key, change.removal);
    else if (change.removal === null) removals.delete(key);
    waiting.set(key, { ...waiting.get(key), ...change });
    if (later) slow ??= setTimeout(flushNotes, 1000);
    else if (!soon) {
      soon = true;
      queueMicrotask(flushNotes);
    }
  };
  const put = (c: NoteKind, id: string, articleId: string, data: unknown, later = false) => queue(c, id, { note: { c, id, articleId, data }, removal: null }, later);
  const drop = (c: Collection, id: string, articleId: string) =>
    queue(c, id, { note: null, removal: fromAccount ? null : { c, id, articleId, at: Date.now() } });

  function saveLists<T extends { id: string }>(c: "highlights" | "glosses", now: Record<string, T[]>, was: Record<string, T[]>) {
    if (now === was) return;
    for (const aid of new Set([...Object.keys(now), ...Object.keys(was)])) {
      const a = now[aid] ?? [];
      const b = was[aid] ?? [];
      if (a === b) continue;
      const old = new Map(b.map((x) => [x.id, x]));
      for (const x of a) {
        if (old.get(x.id) !== x) put(c, x.id, aid, x, c === "glosses" && (x as unknown as Gloss).turns.some((t) => t.streaming));
        old.delete(x.id);
      }
      for (const id of old.keys()) drop(c, id, aid);
    }
  }

  /* The shelf and the reading places are small and needed for the first screen, so they stay in localStorage. */
  let shelfTimer: ReturnType<typeof setTimeout> | null = null;
  const flushShelf = () => {
    if (!shelfTimer) return;
    clearTimeout(shelfTimer);
    shelfTimer = null;
    writeShelf();
  };
  let placeTimer: ReturnType<typeof setTimeout> | null = null;
  const flushPlaces = () => {
    if (!placeTimer) return;
    clearTimeout(placeTimer);
    placeTimer = null;
    writePlaces();
  };

  useStore.subscribe((st, prev) => {
    if (!st.hydrated) return;
    if (st.progress !== prev.progress) {
      placeTimer ??= setTimeout(flushPlaces, 800);
      if (prev.hydrated) for (const id of Object.keys(prev.progress)) if (!(id in st.progress)) drop("progress", id, id);
    }
    if (loading || !prev.hydrated) return;
    if (st.library !== prev.library) {
      shelfTimer ??= setTimeout(flushShelf, 300);
      const now = new Set(st.library.map((x) => x.id));
      const was = new Set(prev.library.map((x) => x.id));
      for (const id of was) if (!now.has(id)) drop("articles", id, id);
      for (const id of now) if (!was.has(id) && removals.has(keyOf("articles", id))) queue("articles", id, { removal: null });
    }
    saveLists("highlights", st.highlights, prev.highlights);
    saveLists("glosses", st.glosses, prev.glosses);
    if (st.briefs !== prev.briefs) {
      // A brief being written again keeps its saved copy until the new one is done.
      for (const [aid, b] of Object.entries(st.briefs)) if (b !== prev.briefs[aid] && b.status === "ready") put("briefs", aid, aid, b);
      for (const aid of Object.keys(prev.briefs)) if (!(aid in st.briefs) && prev.briefs[aid].status === "ready") drop("briefs", aid, aid);
    }
  });

  // Leaving or switching away (a phone may kill the page after this): write what is still waiting.
  const flushAll = () => {
    flushNotes();
    flushShelf();
    flushPlaces();
  };
  window.addEventListener("pagehide", flushAll);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flushAll());
}

/* Texts live in IndexedDB, which holds far more than localStorage's few
   megabytes. Older builds kept them in localStorage; they move over on first read. */

const DB_NAME = "gloss";
const DOCS = "docs";
/** The original files of imported PDFs/EPUBs/DOCXs, for re-formatting. Local only; never synced. */
const FILES = "files";
/** Cached hybrid-formatting LLM decisions keyed by content fingerprint. Local only. */
const FORMAT_CACHE = "format_cache";
let dbp: Promise<IDBDatabase> | null = null;

function idb(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 3);
    req.onupgradeneeded = () => {
      for (const name of [DOCS, FILES, FORMAT_CACHE]) if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  dbp.catch(() => (dbp = null));
  return dbp;
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>, store = DOCS): Promise<T> {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const req = fn(db.transaction(store, mode).objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function docKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  try {
    const dbKeys = await tx<IDBValidKey[]>("readonly", (s) => s.getAllKeys());
    for (const k of dbKeys ?? []) keys.add(String(k));
  } catch {}
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(DOC_PREFIX)) keys.add(k.slice(DOC_PREFIX.length));
    }
  } catch {}
  return keys;
}

export async function saveDoc(a: Article): Promise<boolean> {
  try {
    await tx("readwrite", (s) => s.put(a, a.id));
    if (ahead?.id === a.id) ahead = null;
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("gloss:doc-saved", { detail: a.id }));
    return true;
  } catch {}
  // No IndexedDB (some private windows): the old, smaller home still works.
  try {
    localStorage.setItem(DOC_PREFIX + a.id, JSON.stringify(a));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("gloss:doc-saved", { detail: a.id }));
    return true;
  } catch {
    return false;
  }
}

export async function loadDoc(id: string): Promise<Article | null> {
  try {
    const a = await tx<Article | undefined>("readonly", (s) => s.get(id));
    if (a) return a;
  } catch {}
  let legacy: Article | null = null;
  try {
    const raw = localStorage.getItem(DOC_PREFIX + id);
    legacy = raw ? (JSON.parse(raw) as Article) : null;
  } catch {}
  if (legacy) {
    try {
      await tx("readwrite", (s) => s.put(legacy, id));
      localStorage.removeItem(DOC_PREFIX + id);
    } catch {}
  }
  return legacy;
}

/** Moves every text an older build left in localStorage into IndexedDB, freeing room for notes. */
async function migrateDocs() {
  let ids: string[] = [];
  try {
    ids = Object.keys(localStorage).filter((k) => k.startsWith(DOC_PREFIX)).map((k) => k.slice(DOC_PREFIX.length));
  } catch {}
  for (const id of ids) await loadDoc(id);
}

/** Keep an imported PDF's original file, by its article id. */
export async function savePdf(id: string, file: Blob): Promise<boolean> {
  try {
    await tx("readwrite", (s) => s.put(file, id), FILES);
    return true;
  } catch {
    return false;
  }
}

/** The original PDF behind an article, when this browser imported it. */
export async function loadPdf(id: string): Promise<Blob | null> {
  try {
    return (await tx<Blob | undefined>("readonly", (s) => s.get(id), FILES)) ?? null;
  } catch {
    return null;
  }
}

/** Read cached hybrid formatting decisions by book content fingerprint. */
export async function loadFormatCache<T>(key: string): Promise<T | null> {
  try {
    const hit = await tx<T | undefined>("readonly", (s) => s.get(key), FORMAT_CACHE);
    if (hit !== undefined) return hit;
  } catch {}
  try {
    const raw = localStorage.getItem(`gloss:fmt:${key}`);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/** Persist hybrid formatting decisions by book content fingerprint so re-imports never re-send. */
export async function saveFormatCache<T>(key: string, value: T): Promise<void> {
  try {
    await tx("readwrite", (s) => s.put(value, key), FORMAT_CACHE);
    return;
  } catch {}
  try {
    localStorage.setItem(`gloss:fmt:${key}`, JSON.stringify(value));
  } catch {}
}

/** Forget this device's copy of a text (not its PDF): it changed elsewhere and is fetched again on open. */
export async function forgetDoc(id: string) {
  if (ahead?.id === id) ahead = null;
  try {
    localStorage.removeItem(DOC_PREFIX + id);
  } catch {}
  try {
    await tx("readwrite", (s) => s.delete(id));
  } catch {}
}

/** The book most likely to be opened next: the last one read that isn't finished. */
export function currentBookId(): string | null {
  const { progress, library } = useStore.getState();
  let best: { id: string; at: number } | null = null;
  for (const x of library) {
    const p = progress[x.id];
    if (p && p.pct < 1 && p.at > (best?.at ?? 0)) best = { id: x.id, at: p.at };
  }
  return best?.id ?? null;
}

/* A book being fetched ahead of the tap that opens it. Handed over once, so nobody shares a copy. */
let ahead: { id: string; doc: Promise<Article | null> } | null = null;
export function primeDoc(id: string) {
  if (ahead?.id !== id) ahead = { id, doc: loadDoc(id) };
}
/** For the reader: the copy fetched ahead if there is one, else from the database. */
export function openDoc(id: string): Promise<Article | null> {
  const got = ahead?.id === id ? ahead.doc : loadDoc(id);
  ahead = null;
  return got;
}

async function dropDoc(id: string) {
  try {
    localStorage.removeItem(DOC_PREFIX + id);
  } catch {}
  try {
    await tx("readwrite", (s) => s.delete(id));
    await tx("readwrite", (s) => s.delete(id), FILES);
  } catch {}
}

const EMPTY: never[] = [];
export const useGlosses = (articleId: string) => useStore((s) => s.glosses[articleId] ?? EMPTY);
export const useHighlights = (articleId: string) => useStore((s) => s.highlights[articleId] ?? EMPTY);
