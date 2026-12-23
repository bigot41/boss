"use client";

/**
 * Painted covers in the browser: kept in their own IndexedDB store, fetched
 * from the account when they were painted on another device, and painted on
 * request when the reader has turned painted covers on (on by default; each
 * one is a call to an image model).
 */

import { api } from "./auth";
import { nameFrom } from "./book-name";
import { isPainted, isTopic } from "./library";
import { useStore, type LibraryItem } from "./store";

const DB = "gloss-covers";
const STORE = "covers";

let opening: Promise<IDBDatabase> | null = null;
function idb(): Promise<IDBDatabase> {
  return (opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  try {
    const db = await idb();
    return await new Promise<T>((resolve, reject) => {
      const r = fn(db.transaction(STORE, mode).objectStore(STORE));
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  } catch {
    return null;
  }
}

/**
 * A cover is kept under the book and the painting it shows ("painted:<when>"), so one painted
 * again on another device is fetched here instead of the old one staying for good.
 */
export const coverKey = (id: string, cover: string) => `${id} ${cover}`;
const urls = new Map<string, string>();

/** Center-crop any raster cover (e.g. 1024x1024 JPEG from FLUX) to 2:3 portrait and downscale to 400x600 WebP. */
export async function cropCoverToWebP(blob: Blob, width = 400, height = 600): Promise<Blob> {
  if (!blob.type.startsWith("image/") || blob.type === "image/svg+xml" || blob.type === "image/webp") return blob;
  if (typeof document === "undefined" || typeof createImageBitmap === "undefined") return blob;
  try {
    const bmp = await createImageBitmap(blob);
    const target = width / height;
    const src = bmp.width / bmp.height;
    let sx = 0;
    let sy = 0;
    let sw = bmp.width;
    let sh = bmp.height;
    if (src > target) {
      sw = Math.round(bmp.height * target);
      sx = Math.round((bmp.width - sw) / 2);
    } else if (src < target) {
      sh = Math.round(bmp.width / target);
      sy = Math.round((bmp.height - sh) / 2);
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bmp.close?.();
      return blob;
    }
    ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, width, height);
    bmp.close?.();
    const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.82));
    return out && out.size > 0 ? out : blob;
  } catch {
    return blob;
  }
}

async function fetchCover(id: string, cover: string): Promise<Blob | "none" | "failed"> {
  try {
    const res = await api(`/api/covers/${encodeURIComponent(id)}?v=${encodeURIComponent(cover)}`);
    if (!res.ok) return res.status === 404 ? "none" : "failed";
    return await cropCoverToWebP(await res.blob());
  } catch {
    return "failed";
  }
}

/** Keep one painting of a book, and drop any earlier one. */
async function keep(id: string, cover: string, blob: Blob) {
  const saved = await tx("readwrite", (s) => s.put(blob, coverKey(id, cover)));
  for (const k of await coverKeys()) if (isOf(id, k) && k !== coverKey(id, cover)) await tx("readwrite", (s) => s.delete(k));
  return saved !== null;
}
const isOf = (id: string, key: string) => key === id || key.startsWith(`${id} `);

/** A painted cover's picture, as an object URL: this device first, then the account. */
export async function paintedUrl(id: string, cover: string): Promise<string | null> {
  const key = coverKey(id, cover);
  const hit = urls.get(key);
  if (hit) return hit;
  let blob = await tx<Blob | undefined>("readonly", (s) => s.get(key));
  if (!blob) {
    const got = await fetchCover(id, cover);
    if (typeof got === "string") return null;
    blob = got;
    await keep(id, cover, blob);
  }
  const url = urls.get(key) ?? URL.createObjectURL(blob);
  urls.set(key, url);
  return url;
}

/** The covers on this phone, by coverKey. */
export const coverKeys = () => tx<IDBValidKey[]>("readonly", (s) => s.getAllKeys()).then((k) => new Set((k ?? []).map(String)));

/** Put one cover on the phone without showing it. "none": the account has no picture for it. */
export async function saveCover(id: string, cover: string): Promise<"ok" | "none" | "failed"> {
  const got = await fetchCover(id, cover);
  if (typeof got === "string") return got;
  return (await keep(id, cover, got)) ? "ok" : "failed";
}

export async function forgetCover(id: string) {
  for (const [k, url] of urls) {
    if (!isOf(id, k)) continue;
    URL.revokeObjectURL(url);
    urls.delete(k);
  }
  for (const k of await coverKeys()) if (isOf(id, k)) await tx("readwrite", (s) => s.delete(k));
}

/** Paint one text's cover. "rest" (the free daily limit) and "signin" mean the queue should stop. */
export async function paint(item: LibraryItem): Promise<"ok" | "rest" | "signin" | "error"> {
  if (!item.scene && !item.title) return "error";
  try {
    const res = await api("/api/covers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: item.id, scene: item.scene, title: item.title, author: item.author, topic: isTopic(item.topic) ? item.topic : "unsorted" }),
    });
    if (res.status === 401) return "signin";
    if (res.status === 429) return "rest";
    if (!res.ok) return "error";
    const cover = `painted:${Date.now()}`;
    await keep(item.id, cover, await cropCoverToWebP(await res.blob()));
    // The painter had to work out which book this is; a file's messy name gets the benefit.
    const now = useStore.getState().library.find((x) => x.id === item.id);
    if (now) useStore.getState().shelve(item.id, { cover, ...nameFrom(now, res.headers.get("x-book")) });
    return "ok";
  } catch {
    return "error";
  }
}

/** Paint one book's cover again on demand ("New cover" in the book's menu). */
export async function regenerateCover(id: string): Promise<"ok" | "rest" | "signin" | "error"> {
  const item = useStore.getState().library.find((x) => x.id === id);
  return item ? paint(item) : "error";
}

let painting = false;

/** Paint books without a cover yet, strictly ONE at a time, until the daily limit is reached. */
export async function paintAll(items: LibraryItem[]): Promise<void> {
  if (painting) return;
  painting = true;
  try {
    const taken = new Set<string>();
    for (;;) {
      const next = useStore
        .getState()
        .library.find((x) => !x.cover?.startsWith("/") && !isPainted(x.cover) && (x.scene || x.title) && !taken.has(x.id) && items.some((i) => i.id === x.id));
      if (!next) return;
      taken.add(next.id);
      const done = await paint(next);
      if (done === "rest" || done === "signin") return;
    }
  } finally {
    painting = false;
  }
}
