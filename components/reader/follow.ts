"use client";

import { create } from "zustand";
import { blockEl } from "@/lib/anchor";

/**
 * Read-along on the page: the word being spoken is lit (CSS Custom Highlight API,
 * `::highlight(gloss-word)`), and the page follows it line by line — a short glide when
 * its line drifts off the reading spot — until the reader scrolls, which hands the page
 * back and offers a way to return.
 */

/** A character offset in an element's text, as a text node and offset. */
export function pointAt(el: HTMLElement, n: number): { node: Node; offset: number } | null {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
    if (n <= t.data.length) return { node: t, offset: n };
    n -= t.data.length;
    last = t;
  }
  return last ? { node: last, offset: last.data.length } : null;
}

/* ---------------- the lit word ---------------- */

type HighlightSet = { clear(): void; add(r: Range): void };
type HighlightApi = { highlights?: Map<string, unknown> };
type CurWord = { block: string; from: number; to: number; range: Range };
let hl: HighlightSet | null = null;
let cur: CurWord | null = null;

function rangeFor(block: string, from: number, to: number): Range | null {
  const root = blockEl(block);
  const el = root?.querySelector<HTMLElement>(".blk-text") ?? root;
  if (!el) return null;
  const a = pointAt(el, from);
  const b = pointAt(el, to);
  if (!a || !b) return null;
  const r = document.createRange();
  r.setStart(a.node, a.offset);
  r.setEnd(b.node, b.offset);
  return r;
}

/** Light a word: characters from..to of a block's text. Returns true if the block is mounted and lit. */
export function showWord(block: string, from: number, to: number): boolean {
  if (cur && cur.block === block && cur.from === from && cur.to === to && cur.range.startContainer.isConnected) return true;
  const range = rangeFor(block, from, to);
  const css = CSS as unknown as HighlightApi;
  const H = (window as unknown as { Highlight?: new () => HighlightSet }).Highlight;
  if (!range) {
    cur = null;
    css.highlights?.delete("gloss-word");
    return false;
  }
  cur = { block, from, to, range };
  if (css.highlights && H) {
    hl ??= new H();
    hl.clear();
    hl.add(range);
    css.highlights.set("gloss-word", hl);
  }
  return true;
}

export function clearWord() {
  cur = null;
  (CSS as unknown as HighlightApi).highlights?.delete("gloss-word");
}

/** Where the lit word is on screen (re-found if the page redrew the paragraph). */
function wordRect(): DOMRect | null {
  if (!cur) return null;
  if (!cur.range.startContainer.isConnected) {
    const r = rangeFor(cur.block, cur.from, cur.to);
    if (!r) return null;
    cur.range = r;
    const css = CSS as unknown as HighlightApi;
    if (hl && css.highlights) {
      hl.clear();
      hl.add(r);
    }
  }
  const r = cur.range.getBoundingClientRect();
  if (r.width || r.height) return r;
  return blockEl(cur.block)?.getBoundingClientRect() ?? null;
}

/* ---------------- following ---------------- */

type FollowState = { away: null | "up" | "down" };
/** Which way the reading spot lies when the page has been scrolled off it (null: it is in view, or still following). */
export const useFollow = create<FollowState>(() => ({ away: null }));

const F = {
  /** The page follows the voice. Off after the reader scrolls. */
  on: true,
  active: false,
  /** Scroll position we last set ourselves: a scroll event that lands elsewhere was the reader's. */
  y: 0,
  /** Gliding to the reading spot right now. */
  gliding: false,
  /** A return was asked for: glide even if the line is only slightly off. */
  rush: false,
  userAt: 0,
  /** When the reader last used a wheel, finger, key or the scrollbar. */
  input: 0,
  pressed: false,
  checkAt: 0,
  /** Subpixel scroll delta accumulated across frames so high-refresh viewports don't stall or quantize. */
  sub: 0,
};

let freeze: () => boolean = () => false;
let wake: () => void = () => {};
/** The player says when the page must not move (a press-and-hold, pick mode); and how to restart its frame loop. */
export function bindFollow(o: { frozen: () => boolean; wake: () => void }) {
  freeze = o.frozen;
  wake = o.wake;
}

const reduced = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const viewH = () => window.visualViewport?.height ?? window.innerHeight;
/** The top bar's height and the player bar element, looked up once per resize instead of every frame. */
let cache: { top: number; bar: HTMLElement | null; barTop: number | null } | null = null;
const dropCache = () => (cache = null);
function bars() {
  if (cache && (!cache.bar || cache.bar.isConnected)) {
    if (!cache.bar) {
      const bar = document.querySelector<HTMLElement>("[data-listen-bar]");
      if (bar) cache = { top: cache.top, bar, barTop: bar.getBoundingClientRect().top - 8 };
    }
    return cache;
  }
  // The top bar's own height: --topbar-h is a calc() with the status bar in it, so it can't be parsed.
  const v = document.querySelector<HTMLElement>("header[data-topbar]")?.offsetHeight ?? 0;
  const bar = document.querySelector<HTMLElement>("[data-listen-bar]");
  return (cache = { top: (v > 0 ? v : 56) + 8, bar, barTop: bar ? bar.getBoundingClientRect().top - 8 : null });
}
const topInset = () => bars().top;
/** The top of the player bar: the lowest place a line can sit and still be read. */
function bottomLimit(): number {
  return bars().barTop ?? viewH();
}
/** Where the line being read rests: about 40% down the screen. */
const target = () => Math.max(topInset() + 20, Math.min(viewH() * 0.4, bottomLimit() - 60));

let lastCheckedCur: CurWord | null = null;
let lastCheckAt = 0;

function setAway(a: FollowState["away"]) {
  if (useFollow.getState().away !== a) useFollow.setState({ away: a });
}

/** Is the line off the screen (or hidden behind the bars), and which way? */
function refreshAway() {
  if (!F.active || F.on) return setAway(null);
  const r = wordRect();
  if (!r) return cur && useFollow.getState().away ? undefined : setAway(null);
  const top = topInset();
  const bottom = bottomLimit();
  if (r.bottom < top) setAway("up");
  else if (r.top > bottom) setAway("down");
  else setAway(null);
}

/** The line sits close enough to the reading spot to take the page back without a jolt. */
function inBand(r: DOMRect): boolean {
  const mid = r.top + r.height / 2;
  return Math.abs(mid - target()) < viewH() * 0.2;
}

function userScrolled() {
  if (!F.active) return;
  F.input = performance.now();
  F.on = false;
  F.gliding = false;
  F.rush = false;
  F.sub = 0;
  F.userAt = performance.now();
  refreshAway();
}

const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " ", "Spacebar"]);
const onWheel = (e: WheelEvent) => {
  if (e.ctrlKey || (e.target as Element | null)?.closest?.("[role=listbox],[role=dialog],[data-listen-bar],textarea")) return;
  userScrolled();
};
const onTouchEnd = () => (F.input = performance.now());
const onTouchMove = (e: TouchEvent) => {
  if ((e.target as Element | null)?.closest?.("[role=listbox],[role=dialog],[data-listen-bar],textarea")) return;
  userScrolled();
};
const onKey = (e: KeyboardEvent) => {
  if (e.metaKey || e.ctrlKey || e.altKey || !SCROLL_KEYS.has(e.key)) return;
  if ((e.target as Element | null)?.closest?.("input,textarea,select,button,a,[contenteditable],[role=listbox],[role=menu],[role=dialog]")) return;
  userScrolled();
};
const onDown = (e: PointerEvent) => {
  // Dragging the scrollbar.
  if (e.pointerType === "mouse" && e.clientX >= document.documentElement.clientWidth) return userScrolled();
  // A press in the text (a hold, a selection, the start of a swipe): the page stays put until it ends.
  if ((e.target as Element | null)?.closest?.(".prose-read")) F.pressed = true;
};
const onUp = () => {
  F.pressed = false;
};
let scrollRaf = 0;
const onScroll = () => {
  if (!F.active) return;
  // Not the place we put it. The reader's if they used a wheel, finger or key a moment ago (a fling still coasting);
  // otherwise the page moved itself (a lazy image, scroll anchoring, a Contents jump) and we only note the new position.
  if (Math.abs(window.scrollY - F.y) > 1.5) {
    F.y = window.scrollY;
    if (performance.now() - F.input < 1500) userScrolled();
  }
  if (!scrollRaf)
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      refreshAway();
    });
};

/** Reading starts (or restarts): follow again, and listen for the reader taking the page. */
export function followStart() {
  followStop();
  F.on = true;
  F.active = true;
  F.gliding = false;
  F.rush = false;
  F.pressed = false;
  F.input = 0;
  F.sub = 0;
  lastCheckedCur = null;
  lastCheckAt = 0;
  dropCache();
  F.y = window.scrollY;
  window.addEventListener("wheel", onWheel, { passive: true, capture: true });
  window.addEventListener("touchmove", onTouchMove, { passive: true, capture: true });
  window.addEventListener("touchend", onTouchEnd, { passive: true, capture: true });
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", dropCache);
  window.visualViewport?.addEventListener("resize", dropCache);
  window.addEventListener("pointerdown", onDown, true);
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("pointercancel", onUp, true);
  window.addEventListener("scroll", onScroll, { passive: true });
}

export function followStop() {
  if (F.active) {
    window.removeEventListener("wheel", onWheel, true);
    window.removeEventListener("touchmove", onTouchMove, true);
    window.removeEventListener("touchend", onTouchEnd, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", dropCache);
    window.visualViewport?.removeEventListener("resize", dropCache);
    window.removeEventListener("pointerdown", onDown, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onUp, true);
    window.removeEventListener("scroll", onScroll);
  }
  F.active = false;
  F.gliding = false;
  F.rush = false;
  F.sub = 0;
  lastCheckedCur = null;
  lastCheckAt = 0;
  cur = null;
  clearWord();
  setAway(null);
}

/** The page is following the voice right now (not handed back to the reader). */
export function following(): boolean {
  return F.active && F.on;
}

/** Sync follow's expected scrollY after external spacer/layout adjustments so it isn't misread as user scroll. */
export function syncFollowScroll() {
  if (!F.active) return;
  F.y = window.scrollY;
  F.sub = 0;
}

/** Take the page back to the line being read, and follow again (the "back to where it's reading" button). */
export function returnToReading(fallback?: () => void) {
  F.on = true;
  F.rush = true;
  F.gliding = true;
  F.sub = 0;
  setAway(null);
  if (!wordRect()) fallback?.();
  wake();
}

/**
 * One frame of following. Returns true while a glide is under way (the caller keeps its frame loop going).
 * Moves only when the line has drifted a line or so from the reading spot, easing the page to it.
 */
export function followFrame(dt: number, now: number): boolean {
  if (!F.active) return false;
  if (F.on && !F.gliding && !F.rush) {
    if (cur === lastCheckedCur && now - lastCheckAt < 150) return false;
    lastCheckedCur = cur;
    lastCheckAt = now;
  }
  const r = wordRect();
  if (!r) return false;
  if (!F.on) {
    // Handed back to the reader: check about four times a second whether the line is home again, and the page quiet.
    if (now - F.checkAt > 250) {
      F.checkAt = now;
      refreshAway();
      if (now - F.userAt > 700 && !F.pressed && inBand(r)) F.on = true;
    }
    if (!F.on) return false;
  }
  if (F.pressed || freeze() || hasSelection()) return F.gliding;

  const e = r.top + r.height / 2 - target();
  const line = Math.max(18, Math.min(40, r.height));
  if (!F.gliding && Math.abs(e) < line * 1.1) return false;
  F.gliding = true;
  if (Math.abs(e) < 1.0) {
    F.gliding = false;
    F.rush = false;
    F.sub = 0;
    return false;
  }
  // Far away (a jump, a long skip): go straight there; the next frames settle it once the page around has laid out.
  const far = Math.abs(e) > viewH() * 2.5;
  let step: number;
  if (reduced() || far) {
    step = e;
    F.sub = 0;
  } else {
    const k = 1 - Math.exp(-dt / (F.rush ? 140 : 220));
    F.sub += e * k;
    if (Math.abs(F.sub) > Math.abs(e)) F.sub = e;
    if (Math.abs(F.sub) < 0.5) return true;
    step = F.sub;
  }
  const before = window.scrollY;
  window.scrollTo({ top: before + step, behavior: "instant" });
  F.y = window.scrollY;
  const moved = F.y - before;
  if (!reduced() && !far) F.sub -= moved;
  // The page can't go further (top or bottom of the text): stop trying once a >=1.1px move produces no scroll.
  if (Math.abs(moved) < 0.01 && (reduced() || far || Math.abs(step) >= 1.1)) {
    F.gliding = false;
    F.rush = false;
    F.sub = 0;
    return false;
  }
  return true;
}

function hasSelection(): boolean {
  const s = window.getSelection();
  return !!s && !s.isCollapsed && !!s.anchorNode && !!(s.anchorNode.parentElement ?? s.anchorNode as Element).closest?.(".prose-read");
}
