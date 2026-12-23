"use client";

/**
 * Who is signed in, for the whole app. The sign-in code (Clerk, ~400 KB) loads
 * after the first screen is up; until then `status` is "loading" and nothing
 * syncs or calls the server. Reading never waits for it.
 */

import { create } from "zustand";
import { keyHeaders } from "./own-key";

type Who = { first: string | null; full: string | null };
type Auth = Who & {
  status: "loading" | "in" | "out" | "failed";
  userId: string | null;
  /** The sign-in code has been asked for. */
  wanted: boolean;
  /** Someone tapped Sign in: open the window as soon as it can. */
  asked: boolean;
};

const WHO_KEY = "gloss:who";
/** How long a server call waits for sign-in before going ahead without it. */
const WAIT_MS = 15_000;

export const useAuth = create<Auth>(() => ({ status: "loading", userId: null, first: null, full: null, wanted: false, asked: false }));

/** The name from last time, so "Sam's library" doesn't change under the reader once sign-in loads. */
export function rememberedName() {
  try {
    const who = JSON.parse(localStorage.getItem(WHO_KEY) || "null") as Who | null;
    if (who && useAuth.getState().status === "loading") useAuth.setState({ first: who.first ?? null, full: who.full ?? null });
  } catch {}
}

export function settleAuth(a: { userId: string | null } & Who) {
  useAuth.setState({ ...a, status: a.userId ? "in" : "out" });
  try {
    if (a.userId) localStorage.setItem(WHO_KEY, JSON.stringify({ first: a.first, full: a.full }));
    else localStorage.removeItem(WHO_KEY);
  } catch {}
}

export const loadAuth = () => useAuth.getState().wanted || useAuth.setState({ wanted: true });

export function signIn() {
  useAuth.setState({ asked: true, wanted: true });
}

/** Resolves true once someone is signed in, false when nobody is or sign-in can't load. */
export function authReady(): Promise<boolean> {
  const done = (s: Auth["status"]) => s !== "loading";
  const st = useAuth.getState();
  if (done(st.status)) return Promise.resolve(st.status === "in");
  if (!navigator.onLine) return Promise.resolve(false);
  loadAuth();
  return new Promise((resolve) => {
    const finish = (v: boolean) => {
      clearTimeout(t);
      off();
      resolve(v);
    };
    const t = setTimeout(() => finish(false), WAIT_MS);
    const off = useAuth.subscribe((s) => done(s.status) && finish(s.status === "in"));
  });
}

/** fetch() for our own server: waits until sign-in has settled, so a call made early isn't refused. AI calls carry the reader's own key, if there is one, and need no sign-in. */
export async function api(path: string, init?: RequestInit): Promise<Response> {
  const own = keyHeaders(path);
  const headers = new Headers(init?.headers);
  for (const [k, v] of Object.entries(own)) headers.set(k, v);
  if (!own["X-OpenRouter-Key"]) await authReady();
  return fetch(path, { ...init, headers });
}
