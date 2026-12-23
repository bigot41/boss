"use client";

/**
 * Local add-on: read-aloud clips in the owner's Google Drive (Gloss/ folder), so a clip
 * recorded on one device plays on another without being recorded again.
 * Files are named by their clip key; each carries its book id so a book's clips list fast.
 */

import { create } from "zustand";
import { api } from "./auth";

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name";

/**
 * How Drive stands. `off`: never connected. `expired`: Google wants the reader to allow it again.
 * `full`: connected, but their Drive has no room, so new audio stays on the device.
 */
export type DriveState = "checking" | "on" | "off" | "signin" | "expired" | "offline" | "failed" | "full";
export const useDrive = create<{ state: DriveState }>(() => ({ state: "checking" }));
const say = (state: DriveState) => useDrive.getState().state !== state && useDrive.setState({ state });

type Tok = { token: string; folder: string; until: number };
let tok: Tok | null = null;
let asking: Promise<Tok | null> | null = null;
/** No Drive here (not connected, signed out, offline): don't ask again for a while. */
let offUntil = 0;
/** An upload found no folder to go in. */
let folderGone = false;

export async function driveToken(force = false): Promise<Tok | null> {
  if (!force && tok && tok.until > Date.now()) return tok;
  if (!navigator.onLine) {
    say("offline");
    return null;
  }
  if (!force && offUntil > Date.now()) return null;
  return (asking ??= api(`/api/drive/token${folderGone ? "?folder=new" : ""}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) })
    .then((r) => r.json())
    .then((j: { connected?: boolean; token?: string; folder?: string; expiresIn?: number; why?: "off" | "signin" | "expired" | "failed" }) => {
      if (!j.connected || !j.token || !j.folder) {
        say(j.why ?? "off");
        offUntil = Date.now() + (j.why === "failed" ? 60_000 : 5 * 60_000);
        return (tok = null);
      }
      if (useDrive.getState().state !== "full") say("on");
      folderGone = false;
      return (tok = { token: j.token, folder: j.folder, until: Date.now() + ((j.expiresIn ?? 3600) - 120) * 1000 });
    })
    .catch(() => {
      say(navigator.onLine ? "failed" : "offline");
      offUntil = Date.now() + 60_000;
      return null;
    })
    .finally(() => (asking = null)));
}

/** Ask again now, whatever the last answer was. */
export async function driveCheck(): Promise<void> {
  offUntil = 0;
  if (useDrive.getState().state === "full") say("on");
  await driveToken(true);
}

/** After disconnecting: drop the cached token and book listings. */
export function driveForget() {
  tok = null;
  offUntil = Date.now() + 5 * 60_000;
  say("off");
  bookCache.clear();
  bookInflight.clear();
  driveWordProps.clear();
  driveWords.clear();
}

/**
 * A clip's word times (hundredths of a second) travel as Drive appProperties: "w0", "w1"... each a run of the
 * comma list under Drive's 124-byte limit per property, so a clip downloaded elsewhere keeps its read-along.
 * Kept as raw property maps during listing and unpacked lazily when a clip is actually fetched.
 */
const driveWordProps = new Map<string, Record<string, string>>();
const driveWords = new Map<string, number[]>();
export function driveWordsOf(key: string): number[] | undefined {
  const cached = driveWords.get(key);
  if (cached) return cached;
  const props = driveWordProps.get(key);
  if (!props) return undefined;
  driveWordProps.delete(key);
  const unpacked = unpackWords(props);
  if (unpacked) driveWords.set(key, unpacked);
  return unpacked ?? undefined;
}
const WORD_PROP = 116;
const WORD_PROPS_MAX = 28;

/** Delta-encode monotonic hundredth-second timestamps so 600+ word packed clips fit inside Drive's 30 appProperties cap. */
function packWords(words: number[]): Record<string, string> {
  const out: Record<string, string> = {};
  let cur = "";
  let n = 0;
  let prev = 0;
  for (const w of words) {
    const v = Math.max(prev, Math.round(w));
    const s = String(v - prev);
    prev = v;
    if (cur && cur.length + 1 + s.length > WORD_PROP) {
      out[`d${n++}`] = cur;
      cur = s;
    } else cur = cur ? `${cur},${s}` : s;
  }
  if (cur) out[`d${n++}`] = cur;
  return n > WORD_PROPS_MAX ? {} : out;
}

function unpackWords(p?: Record<string, string>): number[] | null {
  if (!p) return null;
  const dParts = Object.keys(p)
    .filter((k) => /^d\d+$/.test(k))
    .sort((a, b) => +a.slice(1) - +b.slice(1))
    .map((k) => p[k]);
  if (dParts.length) {
    const deltas = dParts.join(",").split(",").map(Number);
    if (!deltas.every((n) => Number.isFinite(n) && n >= 0)) return null;
    const out: number[] = [];
    let acc = 0;
    for (const d of deltas) {
      acc += d;
      out.push(acc);
    }
    return out;
  }
  const parts = Object.keys(p)
    .filter((k) => /^w\d+$/.test(k))
    .sort((a, b) => +a.slice(1) - +b.slice(1))
    .map((k) => p[k]);
  if (!parts.length) return null;
  const nums = parts.join(",").split(",").map(Number);
  return nums.every((n) => Number.isFinite(n)) ? nums : null;
}

const fileName = (key: string) => `${key}.audio`;
const keyOf = (name: string) => name.replace(/\.audio$/, "");

const BOOK_TTL = 5 * 60_000;
const bookCache = new Map<string, { at: number; map: Map<string, string> }>();
const bookInflight = new Map<string, Promise<Map<string, string> | null>>();

async function call(url: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<Response | null> {
  const t = await driveToken();
  if (!t) return null;
  const go = (tk: string) => fetch(url, { signal: AbortSignal.timeout(timeoutMs), ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${tk}` } });
  let r = await go(t.token);
  if (r.status === 401) {
    const t2 = await driveToken(true);
    if (!t2) return null;
    r = await go(t2.token);
  }
  return r;
}

/** Every clip of a book already in Drive: clip key → file id. Null when Drive couldn't be read (so nothing is re-uploaded). */
export async function driveBook(book: string): Promise<Map<string, string> | null> {
  const hit = bookCache.get(book);
  if (hit && Date.now() - hit.at < BOOK_TTL) return hit.map;
  const running = bookInflight.get(book);
  if (running) return running;
  const p = (async () => {
    const out = new Map<string, string>();
    const t = await driveToken();
    if (!t) return null;
    const q = `'${t.folder}' in parents and trashed = false and appProperties has { key='book' and value='${book.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}' }`;
    let page: string | undefined;
    do {
      const u = `${API}/files?q=${encodeURIComponent(q)}&fields=nextPageToken,files(id,name,appProperties)&pageSize=1000${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`;
      const r = await call(u).catch(() => null);
      if (!r?.ok) return null;
      const j = (await r.json().catch(() => null)) as { nextPageToken?: string; files?: { id: string; name: string; appProperties?: Record<string, string> }[] } | null;
      if (!j) return null;
      for (const f of j.files ?? []) {
        const key = keyOf(f.name);
        out.set(key, f.id);
        if (f.appProperties) driveWordProps.set(key, f.appProperties);
      }
      page = j.nextPageToken;
    } while (page);
    bookCache.set(book, { at: Date.now(), map: out });
    return out;
  })().finally(() => bookInflight.delete(book));
  bookInflight.set(book, p);
  return p;
}

export async function driveGet(id: string): Promise<Blob | null> {
  const r = await call(`${API}/files/${id}?alt=media`, {}, 30_000).catch(() => null);
  return r?.ok ? r.blob() : null;
}

export async function drivePut(key: string, book: string, blob: Blob, words?: number[]): Promise<string | null> {
  const t = await driveToken();
  if (!t) return null;
  const meta = { name: fileName(key), parents: [t.folder], appProperties: { book, ...(words ? packWords(words) : {}) }, mimeType: blob.type || "audio/mpeg" };
  // multipart/related, as Drive documents it.
  const b = `gloss${crypto.randomUUID().replace(/-/g, "")}`;
  const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: ${meta.mimeType}\r\n\r\n`, blob, `\r\n--${b}--`]);
  const r = await call(UPLOAD, { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${b}` }, body }).catch(() => null);
  if (!r) return null;
  if (!r.ok) {
    const why = r.status === 403 ? await r.text().catch(() => "") : "";
    if (/storageQuotaExceeded/.test(why)) say("full");
    // The folder was deleted in Drive: the next token comes with a new one.
    if (r.status === 404) {
      folderGone = true;
      tok = null;
    }
    return null;
  }
  if (useDrive.getState().state === "full") say("on");
  const id = ((await r.json()) as { id?: string }).id ?? null;
  if (id) {
    bookCache.get(book)?.map.set(key, id);
    if (words) driveWords.set(key, words);
  }
  return id;
}
