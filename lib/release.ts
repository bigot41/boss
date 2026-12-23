"use client";

/**
 * Moving an open app onto a newer release without the user having to close it.
 *
 * public/sw.js opens the saved release at once and fetches a newer one behind it. When that lands, a screen
 * nobody has touched yet starts again on it. Never in a book, with something open or playing, or while a
 * shared book is coming in: then it waits for the next launch, or for the app to be left for a while.
 */
import { closable } from "./native";
import { screenOf } from "./route";

const AWAY = 5 * 60_000;
const STAMP = "gloss-switched";
let touched = false;
let leftAt = 0;
let holds = 0;

/** No switching until this is done. */
export async function hold<T>(work: Promise<T>): Promise<T> {
  holds++;
  try {
    return await work;
  } finally {
    holds--;
  }
}

/** A release that finished saving after this page was opened. The first one ever is what the page already runs. */
async function newerSaved() {
  const hit = await (await caches.open("gloss-meta")).match("/current");
  const cur = hit ? ((await hit.json()) as { prev?: string | null; at?: number }) : null;
  return Boolean(cur?.prev && cur.at && cur.at > performance.timeOrigin);
}

const quiet = () =>
  !touched &&
  !holds &&
  !["read", null].includes(screenOf(window.location.pathname)) &&
  (navigator.mediaSession?.playbackState ?? "none") === "none" &&
  !closable();

async function switchOver() {
  try {
    if (!quiet() || !(await newerSaved()) || !quiet()) return;
    // Should a release ever look new every time, the page still starts again only once in a while.
    if (Date.now() - Number(sessionStorage.getItem(STAMP) ?? 0) < AWAY) return;
    sessionStorage.setItem(STAMP, String(Date.now()));
    window.location.reload();
  } catch {}
}

export function watchReleases() {
  const worker = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
  if (!worker || typeof caches === "undefined") return () => {};
  const onTouch = () => (touched = true);
  const onWorker = (e: MessageEvent) => {
    // It asked for a part of the app that a newer release has replaced; the newer one is saved by now.
    if (e.data?.outdated) window.location.reload();
    if (e.data?.newer) void switchOver();
  };
  const onShow = () => {
    if (document.visibilityState !== "visible") return void (leftAt = Date.now());
    if (leftAt && Date.now() - leftAt > AWAY) touched = false;
    // An app left open for days still hears about new releases.
    worker.controller?.postMessage({ check: true });
    void switchOver();
  };
  worker.addEventListener("message", onWorker);
  document.addEventListener("visibilitychange", onShow);
  window.addEventListener("pointerdown", onTouch, true);
  window.addEventListener("keydown", onTouch, true);
  // A tap from before the app was listening counts too.
  touched ||= navigator.userActivation?.hasBeenActive ?? false;
  void switchOver();
  return () => {
    worker.removeEventListener("message", onWorker);
    document.removeEventListener("visibilitychange", onShow);
    window.removeEventListener("pointerdown", onTouch, true);
    window.removeEventListener("keydown", onTouch, true);
  };
}
