/**
 * Notes, answers and briefs on this device: one record each, in a database of their own.
 *
 * Its own database on purpose. Raising the version of the "gloss" database would lock out a page
 * still running the previous release, and would stop that release from opening the books at all
 * if we ever had to go back to it.
 *
 * A removal is written down as a record (`removed`), so sync only ever deletes what the reader
 * deleted. Something that is merely missing is never treated as a delete.
 */

export type NoteKind = "highlights" | "glosses" | "briefs";
export type Collection = "articles" | NoteKind | "progress";
export type NoteRecord = { c: NoteKind; id: string; articleId: string; data: unknown };
export type Removal = { c: Collection; id: string; articleId: string; at: number };
export type SavedNotes = {
  highlights: Record<string, unknown[]>;
  glosses: Record<string, unknown[]>;
  briefs: Record<string, unknown>;
};

const DB_NAME = "gloss-notes";
const NOTES = "notes";
const REMOVED = "removed";
const STATE = "state";

let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      for (const name of [NOTES, REMOVED, STATE]) if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name);
    };
    req.onsuccess = () => {
      // A later release may need to upgrade this: let go when it asks.
      req.result.onversionchange = () => {
        req.result.close();
        dbp = null;
      };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
  dbp.catch(() => (dbp = null));
  return dbp;
}

/** Runs one transaction and resolves only once it is really written. */
async function run<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    const req = fn(t);
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error("The save was cancelled."));
  });
}

export const keyOf = (c: Collection, id: string) => `${c}:${id}`;

const byCreated = (a: unknown, b: unknown) => ((a as { createdAt?: number }).createdAt ?? 0) - ((b as { createdAt?: number }).createdAt ?? 0);

export async function loadNotes(): Promise<SavedNotes> {
  const rows = (await run<NoteRecord[]>([NOTES], "readonly", (t) => t.objectStore(NOTES).getAll())) ?? [];
  const out: SavedNotes = { highlights: {}, glosses: {}, briefs: {} };
  for (const r of rows) {
    if (r.c === "briefs") out.briefs[r.articleId] = r.data;
    else (out[r.c][r.articleId] ??= []).push(r.data);
  }
  for (const c of ["highlights", "glosses"] as const) for (const list of Object.values(out[c])) list.sort(byCreated);
  return out;
}

export async function loadRemovals(): Promise<Removal[]> {
  return (await run<Removal[]>([REMOVED], "readonly", (t) => t.objectStore(REMOVED).getAll())) ?? [];
}

export async function forgetRemovals(keys: string[]): Promise<void> {
  if (!keys.length) return;
  await run([REMOVED], "readwrite", (t) => {
    for (const k of keys) t.objectStore(REMOVED).delete(k);
  });
}

/** One change waiting to be written: a note to put (or drop), and a removal to write down (or take back). */
export type Change = { note?: NoteRecord | null; removal?: Removal | null };

/** All or nothing: a note never goes without its removal being written down in the same step. */
export async function writeChanges(changes: Map<string, Change>): Promise<void> {
  if (!changes.size) return;
  await run([NOTES, REMOVED], "readwrite", (t) => {
    const notes = t.objectStore(NOTES);
    const removed = t.objectStore(REMOVED);
    for (const [key, ch] of changes) {
      if (ch.note) notes.put(ch.note, key);
      else if (ch.note === null) notes.delete(key);
      if (ch.removal) removed.put(ch.removal, key);
      else if (ch.removal === null) removed.delete(key);
    }
  });
}

/** Small facts about this device: what was moved over, and what the account already has. */
export async function readState<T>(key: string): Promise<T | undefined> {
  return (await run<T>([STATE], "readonly", (t) => t.objectStore(STATE).get(key))) ?? undefined;
}
export async function writeState(key: string, value: unknown): Promise<void> {
  await run([STATE], "readwrite", (t) => void t.objectStore(STATE).put(value, key));
}

/* ---------------- moving over from the old single save ---------------- */

export type OldSave = {
  glosses?: Record<string, { id: string }[]>;
  highlights?: Record<string, { id: string }[]>;
  briefs?: Record<string, { status?: string }>;
};

export function recordsOf(old: OldSave): NoteRecord[] {
  const rows: NoteRecord[] = [];
  for (const c of ["highlights", "glosses"] as const)
    for (const [articleId, list] of Object.entries(old[c] ?? {})) for (const x of list) rows.push({ c, id: x.id, articleId, data: x });
  for (const [articleId, b] of Object.entries(old.briefs ?? {})) if (b.status === "ready") rows.push({ c: "briefs", id: articleId, articleId, data: b });
  return rows;
}

/**
 * Copies every note out of the old save into its own record, reads each one back and compares it.
 * Notes already here, and notes the reader has since deleted (`known`: moved over before), are left as
 * they are, so this can run twice. Throws if anything does not match; the caller then keeps using the old save, which is
 * never changed here.
 */
export async function moveNotes(old: OldSave, known: ReadonlySet<string> = new Set()): Promise<number> {
  const rows = recordsOf(old);
  if (!rows.length) return 0;
  const have = new Set(((await run<IDBValidKey[]>([NOTES], "readonly", (t) => t.objectStore(NOTES).getAllKeys())) ?? []).map(String));
  const gone = new Set((await loadRemovals()).map((r) => keyOf(r.c, r.id)));
  const todo = new Map<string, Change>();
  for (const r of rows) {
    const key = keyOf(r.c, r.id);
    if (!have.has(key) && !gone.has(key) && !known.has(key)) todo.set(key, { note: r });
  }
  await writeChanges(todo);
  const saved = new Map(((await run<NoteRecord[]>([NOTES], "readonly", (t) => t.objectStore(NOTES).getAll())) ?? []).map((r) => [keyOf(r.c, r.id), r]));
  for (const [key, ch] of todo) {
    if (JSON.stringify(saved.get(key)) !== JSON.stringify(ch.note)) throw new Error(`A note did not copy over correctly (${key}).`);
  }
  return todo.size;
}

/** A short fingerprint of a string (cyrb53), to tell whether it changed. */
export function fingerprint(s: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    a = Math.imul(a ^ ch, 2654435761);
    b = Math.imul(b ^ ch, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${s.length.toString(36)}.${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}`;
}
