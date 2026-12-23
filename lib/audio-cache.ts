"use client";

/**
 * Local add-on: recorded voice clips, kept on this device (IndexedDB) so a passage
 * is only ever recorded once. A clip is known by its book, voice and exact text.
 */

import type { Tally } from "./phone-plan";

const DB = "gloss-audio";
const STORE = "clips";

/** `words`: when each word of the clip begins, in hundredths of a second (absent for clips recorded before read-along, or from Drive). */
export type Clip = { key: string; book: string; voice: string; blob: Blob; at: number; words?: number[] };

let opening: Promise<IDBDatabase> | null = null;
function idb(): Promise<IDBDatabase> {
  return (opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "key" }).createIndex("book", "book");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return idb()
    .then(
      (db) =>
        new Promise<T>((resolve, reject) => {
          const tx = db.transaction(STORE, mode);
          const r = fn(tx.objectStore(STORE));
          r.onerror = () => reject(r.error);
          // A write only counts once it is on disk (running out of space aborts the transaction).
          if (mode === "readonly") r.onsuccess = () => resolve(r.result);
          else {
            tx.oncomplete = () => resolve(r.result);
            tx.onabort = () => reject(tx.error);
          }
        }),
    )
    .catch((err: unknown) => {
      noRoom = (err as DOMException | null)?.name === "QuotaExceededError";
      return null;
    });
}
/** The last failed save failed because the device is full. */
let noRoom = false;

/** A short, stable fingerprint of a passage (FNV-1a, two seeds). */
function hash(s: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

export const voiceKey = (v: { engine: string; id: string }) => `${v.engine}:${v.id}`;
export const clipKey = (book: string, voice: string, text: string) => `${book}|${voice}|${hash(text)}`;

export const getClip = (key: string) => run<Clip | undefined>("readonly", (s) => s.get(key)).then((c) => c ?? null);
/** A small tally per book (clips, bytes), so listing doesn't read the audio itself. */
const SIZE_KEY = "gloss:audio-size";
export function tally(): Tally {
  try {
    return JSON.parse(localStorage.getItem(SIZE_KEY) ?? "{}");
  } catch {
    return {};
  }
}
function saveTally(t: Tally) {
  try {
    localStorage.setItem(SIZE_KEY, JSON.stringify(t));
  } catch {}
}

/** Saves a clip; false when the device refused (out of space). */
export async function putClip(c: Clip): Promise<boolean> {
  const old = await getClip(c.key);
  if ((await run("readwrite", (s) => s.put(c))) === null) {
    if (noRoom) window.dispatchEvent(new CustomEvent("gloss:storage-full", { detail: "audio" }));
    return false;
  }
  const t = tally();
  const o = t[c.book] ?? { clips: 0, bytes: 0 };
  t[c.book] = { clips: o.clips + (old ? 0 : 1), bytes: Math.max(0, o.bytes - (old?.blob.size ?? 0)) + c.blob.size };
  saveTally(t);
  return true;
}

/** Every clip key saved for a book (all voices). */
export const bookKeys = (book: string) => run<IDBValidKey[]>("readonly", (s) => s.index("book").getAllKeys(book)).then((k) => new Set((k ?? []).map(String)));

/** What is saved for one book on this device. */
export const bookAudio = (book: string) => tally()[book] ?? null;

export async function deleteBookAudio(book: string) {
  const keys = await bookKeys(book);
  await idb()
    .then(
      (db) =>
        new Promise<void>((resolve) => {
          const tx = db.transaction(STORE, "readwrite");
          const s = tx.objectStore(STORE);
          for (const k of keys) s.delete(k);
          tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
        }),
    )
    .catch(() => {});
  const t = tally();
  delete t[book];
  saveTally(t);
}

const EDGE_PURGED_KEY = "gloss:edge-purged-v1";

/** Remove any Edge Neural clips previously saved on this device (Edge is streamed on the fly, never stored). */
export async function deleteEdgeClips() {
  try {
    if (localStorage.getItem(EDGE_PURGED_KEY) === "1") return;
    const db = await idb();
    const edgeKeys: IDBValidKey[] = [];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const s = tx.objectStore(STORE);
      const req = s.openKeyCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) return;
        if (String(cur.key).includes("|edge:")) edgeKeys.push(cur.key);
        cur.continue();
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
    if (edgeKeys.length) {
      const removed = new Map<string, { clips: number; bytes: number }>();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        const s = tx.objectStore(STORE);
        let i = 0;
        const next = () => {
          if (i >= edgeKeys.length) return;
          const k = edgeKeys[i++];
          const g = s.get(k);
          g.onsuccess = () => {
            const c = g.result as Clip | undefined;
            if (c) {
              const o = removed.get(c.book) ?? { clips: 0, bytes: 0 };
              o.clips++;
              o.bytes += c.blob?.size ?? 0;
              removed.set(c.book, o);
            }
            s.delete(k);
            next();
          };
          g.onerror = () => next();
        };
        next();
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        tx.onerror = () => reject(tx.error);
      });
      if (removed.size) {
        const t = tally();
        for (const [book, r] of removed) {
          const o = t[book];
          if (!o) continue;
          const clips = Math.max(0, o.clips - r.clips);
          const bytes = Math.max(0, o.bytes - r.bytes);
          if (clips === 0) delete t[book];
          else t[book] = { clips, bytes };
        }
        saveTally(t);
      }
    }
    try {
      localStorage.setItem(EDGE_PURGED_KEY, "1");
    } catch {}
  } catch {}
}

/** Ask the browser not to clear saved audio when space runs low. */
export function keepStorage() {
  navigator.storage?.persist?.().catch(() => {});
}
