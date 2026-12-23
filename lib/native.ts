"use client";

/** What the Android app adds to the page. Everywhere else `native()` is undefined. */

export type Shared = { text?: string; url?: string; name?: string; type?: string; error?: string };

type NativeApp = {
  start: (o: { title: string; author?: string; playing: boolean }) => Promise<void>;
  stop: () => Promise<void>;
  haptic?: (o: { kind: "tick" | "major" | "confirm" }) => Promise<void>;
  /* From version 2 on. An older app on the phone doesn't have these. */
  art?: (o: { data?: string }) => Promise<void>;
  look?: (o: { color: string; dark: boolean; auto: boolean }) => Promise<void>;
  save?: (o: { name: string; type: string; data: string }) => Promise<void>;
  takeShared?: () => Promise<Shared>;
  addListener?: {
    (ev: "control", fn: (e: { action: string }) => void): unknown;
    (ev: "shared", fn: () => void): unknown;
  };
};

export const native = (): NativeApp | undefined =>
  typeof window === "undefined" ? undefined : (window as unknown as { Capacitor?: { Plugins?: { GlossAudio?: NativeApp } } }).Capacitor?.Plugins?.GlossAudio;

/** A file's bytes as base64, the only way across to the app. */
export const base64 = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });

const OPEN = "[aria-modal], [role=dialog], [role=menu], [role=listbox], [role=toolbar], [data-composer-sheet]";
const showing = (el: Element) => el.getClientRects().length > 0 && !el.closest("[inert], [aria-hidden=true]") && getComputedStyle(el).visibility !== "hidden";
/** What Back would close: the sheet or menu on top. */
export const closable = () => [...document.querySelectorAll(OPEN)].filter(showing).pop();
let last: { el: Element; at: number } | null = null;

/**
 * The phone's Back button: close the sheet or menu on top, as Esc does. False when there is nothing to
 * close, and the app goes back a page. A sheet that ignored the last press doesn't get to block a second.
 */
export function closeTop(readerOpen: boolean): boolean {
  const top = closable();
  if (!top && !readerOpen) return false;
  const el = top ?? document.body;
  if (last?.el === el && Date.now() - last.at < 1500) return false;
  last = { el, at: Date.now() };
  const from = document.activeElement && el.contains(document.activeElement) ? document.activeElement : el;
  from.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  return true;
}
