"use client";

import { useEffect } from "react";
import { connection, freeSpace, useOfflineBooks } from "@/lib/offline-books";
import { watchReleases } from "@/lib/release";
import { useRoute } from "@/lib/route";
import { useStore } from "@/lib/store";

/** Send every loaded same-origin /_next/static/* URL (including lazy dynamic chunks) to the SW. */
export function reportStaticAssets() {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    const origin = window.location.origin;
    const urls = entries
      .map((e) => e.name)
      .filter((n) => n.startsWith(`${origin}/_next/static/`));
    if (!urls.length) return;
    const ctrl = navigator.serviceWorker.controller;
    if (ctrl) {
      ctrl.postMessage({ keepAssets: urls });
      return;
    }
    navigator.serviceWorker.ready
      .then((reg) => reg.active?.postMessage({ keepAssets: urls }))
      .catch(() => {});
  } catch {}
}

/** Local add-on: keeps Boss working with no signal (public/sw.js) and keeps library texts on this phone. */
export function Offline() {
  const { path } = useRoute();
  const hydrated = useStore((s) => s.hydrated);
  const libraryLen = useStore((s) => s.library.length);
  const online = useOfflineBooks((s) => s.online);

  useEffect(() => {
    const st = useOfflineBooks.getState();
    st.setOnline(navigator.onLine);
    void st.refresh();

    const onOnline = () => {
      useOfflineBooks.getState().setOnline(true);
      void useOfflineBooks.getState().keepUp({ retryFailed: true });
      reportStaticAssets();
    };
    const onOffline = () => {
      useOfflineBooks.getState().setOnline(false);
    };
    const onDocSaved = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (id) useOfflineBooks.getState().markSaved(id);
    };
    // Back on Wi-Fi: covers and audio that waited for it can come down.
    const onNet = () => void useOfflineBooks.getState().keepUp();
    // No room left for a note or a clip: make some, from audio only. The save itself tries again on its own.
    const onFull = (e: Event) => void freeSpace((e as CustomEvent<string>).detail === "notes");
    const stopWatching = watchReleases();
    const net = connection();
    net?.addEventListener?.("change", onNet);
    window.addEventListener("gloss:storage-full", onFull);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("gloss:doc-saved", onDocSaved);
    return () => {
      stopWatching();
      net?.removeEventListener?.("change", onNet);
      window.removeEventListener("gloss:storage-full", onFull);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("gloss:doc-saved", onDocSaved);
    };
  }, []);

  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .register("/sw.js")
      .then(() => {
        reportStaticAssets();
        setTimeout(reportStaticAssets, 2000);
      })
      .catch(() => {});

    // Watch for lazy next/dynamic chunks finishing after initial load and send them to SW.
    let pending: string[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const origin = window.location.origin;
    const flush = () => {
      flushTimer = null;
      if (!pending.length) return;
      const batch = [...new Set(pending)];
      pending = [];
      const ctrl = navigator.serviceWorker.controller;
      if (ctrl) ctrl.postMessage({ keepAssets: batch });
      else navigator.serviceWorker.ready.then((r) => r.active?.postMessage({ keepAssets: batch })).catch(() => {});
    };
    let obs: PerformanceObserver | null = null;
    try {
      obs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.name.startsWith(`${origin}/_next/static/`)) pending.push(entry.name);
        }
        if (pending.length && !flushTimer) flushTimer = setTimeout(flush, 250);
      });
      obs.observe({ type: "resource", buffered: true });
    } catch {}
    return () => {
      obs?.disconnect();
      if (flushTimer) clearTimeout(flushTimer);
    };
  }, []);

  // After route changes, report any newly loaded next/dynamic chunks to the SW.
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !online) return;
    const t = setTimeout(reportStaticAssets, 1200);
    return () => clearTimeout(t);
  }, [path, online]);

  // Everything on this phone: runs quietly once the shelf is up, and again when leaving a screen (the current book may have changed).
  useEffect(() => {
    if (!hydrated || !libraryLen || !navigator.onLine) return;
    const t = setTimeout(() => {
      void useOfflineBooks.getState().keepUp();
    }, 4000);
    return () => clearTimeout(t);
  }, [hydrated, libraryLen, online, path]);

  return null;
}
