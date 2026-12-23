"use client";

/**
 * The reader's own OpenRouter key. It lives on this device only (localStorage), is never synced, and goes out with
 * our AI calls in its own header. Connecting uses OpenRouter's sign-in (PKCE), so nobody has to copy a key by hand.
 */

import { create } from "zustand";

const KEY = "gloss:or-key";
const WAY = "gloss:or-connect";
export const KEY_SHAPE = /^sk-or-[\w-]{20,200}$/;

function read(): string | null {
  try {
    const k = localStorage.getItem(KEY);
    return k && KEY_SHAPE.test(k) ? k : null;
  } catch {
    return null;
  }
}

/** `asking`: the "Your AI key" window is open. */
export const useOwnKey = create<{ key: string | null; asking: boolean }>(() => ({ key: typeof window === "undefined" ? null : read(), asking: false }));
export const askForKey = (asking = true) => useOwnKey.setState({ asking });

if (typeof window !== "undefined") window.addEventListener("storage", (e) => (e.key === KEY || e.key === null) && useOwnKey.setState({ key: read() }));

export function setOwnKey(key: string | null) {
  try {
    if (key) localStorage.setItem(KEY, key);
    else localStorage.removeItem(KEY);
  } catch {}
  useOwnKey.setState({ key });
}

const AI = /^\/api\/(ask|brief|shelve|format-adjudicate|pdf-page|speak)$/;

/** For our own AI routes only: the reader's time zone, and their key if there is one. */
export function keyHeaders(path: string): Record<string, string> {
  const { key } = useOwnKey.getState();
  if (!AI.test(path)) return {};
  return { ...(key ? { "X-OpenRouter-Key": key } : {}), "X-Time-Zone": Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" };
}

/**
 * Whether OpenRouter's own page can bring the reader back here. From the Android app and an iPhone home-screen app it
 * opens in another browser, which has neither this app's storage nor its books: there the key is pasted instead.
 */
export function canConnect(): boolean {
  if ((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) return false;
  return !(navigator as unknown as { standalone?: boolean }).standalone;
}

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function connect() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  sessionStorage.setItem(WAY, JSON.stringify({ verifier, back: location.pathname + location.search + location.hash }));
  location.assign(`https://openrouter.ai/auth?${new URLSearchParams({ callback_url: `${location.origin}/connect`, code_challenge: challenge, code_challenge_method: "S256" })}`);
}

/** The second half, on /connect: swaps the one-time code for a key. Resolves to where the reader was. */
export async function finishConnect(code: string | null): Promise<string> {
  let way: { verifier?: string; back?: string } = {};
  try {
    way = JSON.parse(sessionStorage.getItem(WAY) ?? "{}");
    sessionStorage.removeItem(WAY);
  } catch {}
  if (!code) throw new Error("OpenRouter didn't connect.");
  if (!way.verifier) throw new Error("This link was opened somewhere else. Start again from Settings.");
  const res = await fetch("https://openrouter.ai/api/v1/auth/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, code_verifier: way.verifier, code_challenge_method: "S256" }),
  });
  const j = (await res.json().catch(() => ({}))) as { key?: string };
  if (!j.key || !KEY_SHAPE.test(j.key)) throw new Error("OpenRouter didn't give a key. Try again.");
  setOwnKey(j.key);
  return way.back?.startsWith("/") && !way.back.startsWith("//") && !way.back.startsWith("/connect") ? way.back : "/library";
}
