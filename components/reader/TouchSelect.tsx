"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Anchor, Point } from "@/lib/store";
import { anchorToRange, cmp, pointFor, rangeToAnchor, textEl } from "@/lib/anchor";
import { useReader } from "./context";

/**
 * Gloss's own text selection for touch screens. The phone's menu (Copy / Share) cannot be
 * hidden everywhere, so inside the reading text native selection is switched off (see
 * globals.css) and this takes over: long-press a word, drag the two handles, or tap a
 * second word to extend. The Lens opens on the result like it does for a mouse selection.
 */

export type TouchSel = { anchor: Anchor | null; busy: boolean };
export const TOUCH_CLEAR = "gloss:touchsel-clear";

type Sel = { start: Point; end: Point };
type View = { rects: { l: number; t: number; w: number; h: number }[]; a: { x: number; top: number; bottom: number }; b: { x: number; top: number; bottom: number } };

const LONG_PRESS_MS = 400;
const SLOP = 10;
const EDGE = 60;

type Seg = { s: number; e: number };
const segmenter: Intl.Segmenter | null = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "word" }) : null;

function words(text: string): Seg[] {
  const out: Seg[] = [];
  if (segmenter) {
    for (const g of segmenter.segment(text)) if (g.isWordLike) out.push({ s: g.index, e: g.index + g.segment.length });
  } else {
    for (const m of text.matchAll(/[\p{L}\p{N}_'’-]+/gu)) out.push({ s: m.index!, e: m.index! + m[0].length });
  }
  return out;
}

/** The word under, or nearest to, a character offset. */
function wordAt(text: string, off: number): Seg | null {
  const ws = words(text);
  if (!ws.length) return null;
  const hit = ws.find((w) => off >= w.s && off < w.e) ?? ws.find((w) => off === w.e);
  if (hit) return hit;
  return ws.reduce((best, w) => (Math.min(Math.abs(off - w.s), Math.abs(off - w.e)) < Math.min(Math.abs(off - best.s), Math.abs(off - best.e)) ? w : best));
}

function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const d = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y);
    if (p) return { node: p.offsetNode, offset: p.offset };
  }
  const r = document.caretRangeFromPoint?.(x, y);
  return r ? { node: r.startContainer, offset: r.startOffset } : null;
}

const hasHighlights = () => typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";
// Safari's support for custom properties inside ::highlight() is patchy, so it gets plain overlay boxes instead.
const safari = () => /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|CriOS|Edg|Android/.test(navigator.userAgent);

export function TouchSelect({ rootEl, onChange }: { rootEl: HTMLElement | null; onChange: (t: TouchSel) => void }) {
  const { ix } = useReader();
  const [view, setView] = useState<View | null>(null);
  const [lit, setLit] = useState(false);
  const selRef = useRef<Sel | null>(null);
  const dragRef = useRef<{ side: "a" | "b"; fixed: Point; dx: number; dy: number; x: number; y: number; id: number } | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const ixRef = useRef(ix);
  ixRef.current = ix;
  const frame = useRef(0);

  const draw = useCallback(() => {
    const s = selRef.current;
    const range = s && anchorToRange(s);
    if (!s || !range) {
      if (hasHighlights()) CSS.highlights.delete("gloss-sel");
      setView(null);
      return;
    }
    const fallback = !hasHighlights() || safari();
    if (!fallback) CSS.highlights.set("gloss-sel", new Highlight(range));
    const rectsOf = (r: Range | null) => (r ? Array.from(r.getClientRects()).filter((q) => q.width > 0 && q.height > 0) : []);
    const a = rectsOf(anchorToRange({ start: s.start, end: { b: s.start.b, o: s.start.o + 1 } }))[0];
    const bs = rectsOf(anchorToRange({ start: { b: s.end.b, o: Math.max(0, s.end.o - 1) }, end: s.end }));
    const b = bs[bs.length - 1];
    if (!a || !b) {
      setView(null);
      return;
    }
    setView({
      rects: fallback ? rectsOf(range).map((q) => ({ l: q.left, t: q.top, w: q.width, h: q.height })) : [],
      a: { x: a.left, top: a.top, bottom: a.bottom },
      b: { x: b.right, top: b.top, bottom: b.bottom },
    });
  }, []);

  const schedule = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(draw);
  }, [draw]);

  const emit = useCallback((busy: boolean) => {
    const s = selRef.current;
    const range = s && anchorToRange(s);
    const a = range && rootEl ? rangeToAnchor(range, rootEl, ixRef.current.texts, ixRef.current.order) : null;
    onChangeRef.current({ anchor: a, busy });
  }, [rootEl]);

  const set = useCallback(
    (s: Sel | null, busy = false) => {
      selRef.current = s;
      draw();
      if (s) emit(busy);
      else onChangeRef.current({ anchor: null, busy: false });
    },
    [draw, emit]
  );

  /** The word at a screen point, as a span inside one block's text. */
  const wordAtPoint = useCallback(
    (x: number, y: number): { b: string; s: number; e: number; o: number } | null => {
      if (!rootEl) return null;
      const c = caretAt(x, y);
      if (!c) return null;
      const node = c.node;
      const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
      if (!el?.closest(".blk-text") || !rootEl.contains(el)) return null;
      const p = pointFor(node, c.offset, "start", rootEl);
      const t = p && textEl(p.b)?.textContent;
      if (!p || !t) return null;
      const w = wordAt(t, p.o);
      return w ? { b: p.b, s: w.s, e: w.e, o: p.o } : null;
    },
    [rootEl]
  );

  // Clear on request (the Lens closed, or moved on to a question).
  useEffect(() => {
    const clear = () => {
      if (!selRef.current) return;
      selRef.current = null;
      draw();
      onChangeRef.current({ anchor: null, busy: false });
    };
    window.addEventListener(TOUCH_CLEAR, clear);
    return () => {
      window.removeEventListener(TOUCH_CLEAR, clear);
      if (hasHighlights()) CSS.highlights.delete("gloss-sel");
    };
  }, [draw]);

  // Keep the drawing on the text as the page moves.
  useEffect(() => {
    if (!view) return;
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [!!view, schedule]); // eslint-disable-line react-hooks/exhaustive-deps

  // Touch handling on the text: attribute for CSS, long-press, tap to extend or clear.
  useEffect(() => {
    if (!rootEl) return;
    const html = document.documentElement;
    let lastType = "mouse";
    let press: { x: number; y: number; t: number; sy: number; inText: boolean; fired: boolean; moved: boolean; timer: ReturnType<typeof setTimeout> | null } | null = null;
    let swallowUntil = 0;

    const cancel = () => {
      if (press?.timer) clearTimeout(press.timer);
      if (press) press.timer = null;
    };
    const inHandle = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.("[data-tsel-handle], .lens, [data-listen-bar]");

    const extendTo = (x: number, y: number) => {
      const s = selRef.current;
      const w = wordAtPoint(x, y);
      if (!s || !w) return false;
      const o = ixRef.current.order;
      const wStart = { b: w.b, o: w.s };
      const wEnd = { b: w.b, o: w.e };
      if (cmp(wStart, s.start, o) < 0) set({ start: wStart, end: s.end });
      else set({ start: s.start, end: cmp(wEnd, s.start, o) > 0 ? wEnd : s.end });
      return true;
    };

    const onDown = (e: PointerEvent) => {
      lastType = e.pointerType;
      if (e.pointerType === "touch") html.dataset.touch = "";
      else delete html.dataset.touch;
      cancel();
      press = null;
      if (e.pointerType !== "touch" || !e.isPrimary || inHandle(e.target)) return;
      if (html.classList.contains("gloss-picking")) return;
      const t = e.target as HTMLElement;
      const inText = !!t.closest?.(".blk-text") && rootEl.contains(t);
      press = { x: e.clientX, y: e.clientY, t: Date.now(), sy: window.scrollY, inText, fired: false, moved: false, timer: null };
      if (!inText) return;
      const p = press;
      p.timer = setTimeout(() => {
        p.timer = null;
        if (p.moved) return;
        const w = wordAtPoint(p.x, p.y);
        if (!w) return;
        p.fired = true;
        navigator.vibrate?.(8);
        set({ start: { b: w.b, o: w.s }, end: { b: w.b, o: w.e } });
      }, LONG_PRESS_MS);
    };
    const onMove = (e: PointerEvent) => {
      if (!press || e.pointerType !== "touch") return;
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLOP) {
        press.moved = true;
        cancel();
      }
    };
    const onScroll = () => {
      if (press && Math.abs(window.scrollY - press.sy) > 3 && !press.fired) {
        press.moved = true;
        cancel();
      }
    };
    const onUp = (e: PointerEvent) => {
      const p = press;
      cancel();
      press = null;
      if (!p || e.pointerType !== "touch") return;
      // The click that follows lifting the finger must not also open a highlight under it.
      if (p.fired) swallowUntil = Date.now() + 350;
      if (p.fired || p.moved || !selRef.current) return;
      if (Date.now() - p.t > 350 || Math.abs(window.scrollY - p.sy) > 3) return;
      if (inHandle(e.target)) return;
      if (p.inText && extendTo(p.x, p.y)) {
        swallowUntil = Date.now() + 350;
        return;
      }
      set(null);
    };
    const onCancel = () => {
      cancel();
      press = null;
    };
    const onClick = (e: MouseEvent) => {
      if (Date.now() < swallowUntil && rootEl.contains(e.target as Node)) {
        swallowUntil = 0;
        e.stopPropagation();
        e.preventDefault();
      }
    };
    const onMenu = (e: Event) => {
      if (lastType === "touch" && (e.target as HTMLElement).closest?.(".prose-read")) e.preventDefault();
    };

    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("pointercancel", onCancel, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("contextmenu", onMenu, true);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancel();
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", onCancel, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("contextmenu", onMenu, true);
      window.removeEventListener("scroll", onScroll);
    };
  }, [rootEl, set, wordAtPoint]);

  /* ---------------- handles ---------------- */

  const moveHandle = useCallback(() => {
    const d = dragRef.current;
    const s = selRef.current;
    if (!d || !s) return;
    const w = wordAtPoint(d.x - d.dx, d.y - d.dy);
    if (!w) return;
    const o = ixRef.current.order;
    const lo = { b: w.b, o: w.s };
    const hi = { b: w.b, o: w.e };
    const next: Sel = cmp(lo, d.fixed, o) < 0 ? { start: lo, end: d.fixed } : { start: d.fixed, end: hi };
    if (cmp(next.start, next.end, o) >= 0) return;
    if (cmp(next.start, s.start, o) === 0 && cmp(next.end, s.end, o) === 0) return;
    selRef.current = next;
    draw();
  }, [draw, wordAtPoint]);

  const autoScroll = useCallback(() => {
    const step = () => {
      const d = dragRef.current;
      if (!d) {
        autoRaf.current = 0;
        return;
      }
      const vh = window.innerHeight;
      const dy = d.y < EDGE ? -Math.ceil(((EDGE - d.y) / EDGE) * 14) : d.y > vh - EDGE ? Math.ceil(((d.y - (vh - EDGE)) / EDGE) * 14) : 0;
      if (dy) {
        window.scrollBy(0, dy);
        moveHandle();
        requestAnimationFrame(step);
      } else autoRaf.current = 0;
    };
    if (!autoRaf.current) autoRaf.current = requestAnimationFrame(step);
  }, [moveHandle]);
  const autoRaf = useRef(0);

  const down = (side: "a" | "b") => (e: React.PointerEvent<HTMLDivElement>) => {
    const s = selRef.current;
    if (!s || !view) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    const end = side === "a" ? view.a : view.b;
    dragRef.current = {
      side,
      fixed: side === "a" ? s.end : s.start,
      dx: e.clientX - end.x,
      dy: e.clientY - (end.top + end.bottom) / 2,
      x: e.clientX,
      y: e.clientY,
      id: e.pointerId,
    };
    setLit(true);
    emit(true);
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    d.x = e.clientX;
    d.y = e.clientY;
    moveHandle();
    autoScroll();
  };
  const up = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    dragRef.current = null;
    setLit(false);
    emit(false);
  };

  if (!view) return null;
  const vh = typeof window === "undefined" ? 0 : window.innerHeight;
  const knob = (side: "a" | "b", p: View["a"]) =>
    p.bottom > 0 && p.top < vh ? (
      <div
        key={side}
        data-tsel-handle={side}
        role="presentation"
        onPointerDown={down(side)}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        className="tsel-handle"
        style={{ left: p.x - 16 + (side === "a" ? -7 : 7), top: p.bottom - 2 }}
      >
        <span className="tsel-stem" style={{ left: 16 - (side === "a" ? -7 : 7) - 1 }} />
        <span className="tsel-knob" data-lit={lit || undefined} />
      </div>
    ) : null;

  return (
    <>
      {view.rects.map((r, i) => (
        <span key={i} aria-hidden className="tsel-rect" style={{ left: r.l, top: r.t, width: r.w, height: r.h }} />
      ))}
      {knob("a", view.a)}
      {knob("b", view.b)}
    </>
  );
}
