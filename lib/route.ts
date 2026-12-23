"use client";

/**
 * Moving between Home, Library, Listen and a book without asking the server.
 *
 * All four screens live in one page (components/shell/AppShell). A tap changes
 * the address with history.pushState, which Next supports, and the shell draws
 * the screen from what is already on the device.
 */

import { useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";

export type Screen = "home" | "library" | "listen" | "read";
/** `seq` changes on every move, so opening the same book again starts it afresh. */
type Route = { path: string; seq: number };

export function screenOf(path: string): Screen | null {
  if (path === "/") return "home";
  if (path === "/library") return "library";
  if (path === "/listen") return "listen";
  return path.startsWith("/read/") ? "read" : null;
}

export function bookIdOf(path: string): string | null {
  const m = path.match(/^\/read\/([^/?#]+)/);
  if (!m || m[1] === "shell") return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

let route: Route | null = null;
/** How many moves were made inside the app: more than none means Back stays in it. */
let depth = 0;
const scrolls = new Map<string, number>();
const listeners = new Set<() => void>();

const current = (): Route => (route ??= { path: window.location.pathname, seq: 0 });
const keepScroll = () => void scrolls.set(current().path, window.scrollY);
const settle = () => {
  route = { path: window.location.pathname, seq: current().seq + 1 };
  for (const l of listeners) l();
};

export function navigate(href: string, opts?: { replace?: boolean }) {
  const url = new URL(href, window.location.href);
  if (url.origin !== window.location.origin || !screenOf(url.pathname)) {
    window.location.assign(url.href);
    return;
  }
  keepScroll();
  // A screen opened by a tap starts at its top; only the three shelves remember where they were.
  if (screenOf(url.pathname) === "read") scrolls.delete(url.pathname);
  const to = url.pathname + url.search + url.hash;
  if (opts?.replace) window.history.replaceState(null, "", to);
  else {
    window.history.pushState(null, "", to);
    depth++;
  }
  settle();
}

/** Back to where the reader came from, or to the library when they came from outside. */
export function goBack() {
  if (depth > 0) window.history.back();
  else navigate("/library", { replace: true });
}

export const scrollFor = (path: string) => scrolls.get(path) ?? 0;

function subscribe(cb: () => void) {
  if (!listeners.size) {
    window.history.scrollRestoration = "manual";
    window.addEventListener("popstate", onPop);
  }
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
    if (!listeners.size) window.removeEventListener("popstate", onPop);
  };
}
function onPop() {
  if (window.location.pathname === current().path) return;
  keepScroll();
  depth = Math.max(0, depth - 1);
  settle();
}

/** The screen to show. While the saved page wakes up it matches the server's copy, then the real address. */
export function useRoute(): Route {
  const served = usePathname();
  const live = useSyncExternalStore(subscribe, current, () => null);
  return live ?? { path: served, seq: 0 };
}
