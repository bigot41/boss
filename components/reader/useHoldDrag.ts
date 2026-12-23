"use client";

import { useCallback, useEffect, useRef } from "react";
import { hapticFeedback } from "@/lib/haptics";

export type HoldAnchor = { x: number; y: number };

export type UseHoldDragOptions = {
  min: number;
  max: number;
  step: number;
  /** Minimum viewport edge margin used when computing edge-aware gain (px). */
  margin?: number;
  /** Long-press delay before hold-drag activates (ms). */
  holdMs?: number;
  /** Movement before the hold fires that cancels the hold (px). */
  moveThreshold?: number;
  snap: (raw: number) => number;
  isMajor: (value: number) => boolean;
  getValue: () => number;
  /** Quick tap handler (fires on pointerup when hold never fired, or keyboard click). */
  onTap: () => void;
  /** Called once when hold activates: show the pill HUD at startValue. */
  onHoldStart: (startValue: number, anchor: HoldAnchor) => void;
  /** Called as the finger drags across discrete steps during a hold. */
  onPreview: (value: number, anchorX: number) => void;
  /** Called when the hold finishes normally (whether changed or not). */
  onHoldEnd: (changed: boolean) => void;
  /** Called when the hold is cancelled via pointercancel or Escape (commits nothing). */
  onHoldCancel: () => void;
  /** Called once on release ONLY if the value actually changed during the hold-drag. */
  onCommit: (value: number) => void;
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function clearSelectionsAndHighlights() {
  try {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) sel.removeAllRanges();
  } catch {}
  try {
    const hl = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    hl?.delete("gloss-sel");
    hl?.delete("gloss-listen");
  } catch {}
}

function setHoldDraggingClass(on: boolean) {
  try {
    document.documentElement.classList.toggle("hold-dragging", on);
  } catch {}
}

export function useHoldDrag(opts: UseHoldDragOptions) {
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const btnElRef = useRef<HTMLButtonElement | null>(null);
  const activePointerId = useRef<number | null>(null);
  const holdTimer = useRef<number | null>(null);
  const downX = useRef(0);
  const downY = useRef(0);
  const lastX = useRef(0);
  const lastY = useRef(0);
  const originX = useRef(0);
  const pxRight = useRef(6);
  const pxLeft = useRef(6);
  const startValue = useRef(0);
  const currentValue = useRef(0);
  const movedBeforeHold = useRef(false);
  const holdActive = useRef(false);
  const swallowClick = useRef(false);

  const clearHoldTimer = useCallback(() => {
    if (holdTimer.current !== null) {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
  }, []);

  const endHoldVisuals = useCallback(() => {
    setHoldDraggingClass(false);
  }, []);

  const cancelMidDrag = useCallback(() => {
    clearHoldTimer();
    if (!holdActive.current) return false;
    holdActive.current = false;
    activePointerId.current = null;
    swallowClick.current = true;
    endHoldVisuals();
    optsRef.current.onHoldCancel();
    return true;
  }, [clearHoldTimer, endHoldVisuals]);

  // Native non-passive touchstart preventDefault blocks Android WebView text selection,
  // long-press callout/Lens, and scroll takeover. Because this can suppress synthetic click
  // events, onTap fires directly from pointerup instead.
  const btnRef = useCallback((el: HTMLButtonElement | null) => {
    const prev = btnElRef.current;
    if (prev && prev !== el) {
      prev.removeEventListener("touchstart", onNativeTouchStart);
    }
    btnElRef.current = el;
    if (el) {
      el.addEventListener("touchstart", onNativeTouchStart, { passive: false });
    }
  }, []);

  useEffect(() => {
    return () => {
      clearHoldTimer();
      setHoldDraggingClass(false);
      btnElRef.current?.removeEventListener("touchstart", onNativeTouchStart);
    };
  }, [clearHoldTimer]);

  const releaseCapture = (el: HTMLButtonElement, pointerId: number) => {
    try {
      if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
    } catch {}
  };

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (activePointerId.current !== null) return;

    clearHoldTimer();
    swallowClick.current = false;
    movedBeforeHold.current = false;
    holdActive.current = false;
    activePointerId.current = e.pointerId;
    downX.current = e.clientX;
    downY.current = e.clientY;
    lastX.current = e.clientX;
    lastY.current = e.clientY;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}

    const holdMs = optsRef.current.holdMs ?? 300;
    holdTimer.current = window.setTimeout(() => {
      holdTimer.current = null;
      if (activePointerId.current === null || movedBeforeHold.current) return;
      const o = optsRef.current;
      const start = o.snap(o.getValue());
      const vw = window.innerWidth;
      const margin = o.margin ?? 12;
      const startX = lastX.current;
      const roomRight = Math.max(0, vw - margin - startX);
      const roomLeft = Math.max(0, startX - margin);
      const stepsToMax = Math.max(0, Math.round((o.max - start) / o.step));
      const stepsToMin = Math.max(0, Math.round((start - o.min) / o.step));

      pxRight.current = stepsToMax > 0 ? clamp(roomRight / stepsToMax, 3, 7) : 6;
      pxLeft.current = stepsToMin > 0 ? clamp(roomLeft / stepsToMin, 3, 7) : 6;

      holdActive.current = true;
      swallowClick.current = true;
      originX.current = startX;
      startValue.current = start;
      currentValue.current = start;

      const rect = btnElRef.current?.getBoundingClientRect();
      const anchorY = rect ? rect.top : lastY.current;

      setHoldDraggingClass(true);
      clearSelectionsAndHighlights();
      hapticFeedback("major");
      o.onHoldStart(start, { x: startX, y: anchorY });
    }, holdMs);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerId !== activePointerId.current) return;
    lastX.current = e.clientX;
    lastY.current = e.clientY;
    const o = optsRef.current;

    if (!holdActive.current) {
      const threshold = o.moveThreshold ?? 8;
      if (!movedBeforeHold.current && Math.hypot(e.clientX - downX.current, e.clientY - downY.current) > threshold) {
        movedBeforeHold.current = true;
        swallowClick.current = true;
        clearHoldTimer();
      }
      return;
    }

    // Once holding, ignore vertical drift completely and keep text selection cleared.
    clearSelectionsAndHighlights();

    const x = e.clientX;
    let next = currentValue.current;
    const pr = Math.max(3, pxRight.current);
    const pl = Math.max(3, pxLeft.current);

    // Clamp anchor when overshooting past max/min so reversing responds on the very first step.
    if (next >= o.max && x > originX.current) originX.current = x;
    if (next <= o.min && x < originX.current) originX.current = x;

    let changed = false;
    while (x - originX.current >= pr && next < o.max) {
      originX.current += pr;
      const stepped = o.snap(next + o.step);
      if (stepped === next) break;
      next = stepped;
      changed = true;
    }
    if (next >= o.max && x > originX.current) originX.current = x;

    while (originX.current - x >= pl && next > o.min) {
      originX.current -= pl;
      const stepped = o.snap(next - o.step);
      if (stepped === next) break;
      next = stepped;
      changed = true;
    }
    if (next <= o.min && x < originX.current) originX.current = x;

    if (changed) {
      currentValue.current = next;
      o.onPreview(next, x);
      hapticFeedback(o.isMajor(next) ? "major" : "tick");
    } else {
      o.onPreview(currentValue.current, x);
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerId !== activePointerId.current) return;
    clearHoldTimer();
    releaseCapture(e.currentTarget, e.pointerId);
    activePointerId.current = null;

    if (!holdActive.current) {
      if (!movedBeforeHold.current) {
        swallowClick.current = true;
        optsRef.current.onTap();
      }
      return;
    }

    holdActive.current = false;
    endHoldVisuals();

    const o = optsRef.current;
    const finalVal = currentValue.current;
    const changed = finalVal !== startValue.current;
    o.onHoldEnd(changed);

    if (changed) {
      o.onCommit(finalVal);
      hapticFeedback("confirm");
    }
  };

  const onPointerCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerId !== activePointerId.current) return;
    clearHoldTimer();
    releaseCapture(e.currentTarget, e.pointerId);
    activePointerId.current = null;
    swallowClick.current = false;

    if (holdActive.current) {
      holdActive.current = false;
      endHoldVisuals();
      optsRef.current.onHoldCancel();
    }
  };

  const onClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (e.detail === 0) {
      // Keyboard activation (Enter / Space) on a focused button.
      optsRef.current.onTap();
      return;
    }
    if (swallowClick.current) {
      swallowClick.current = false;
      e.preventDefault();
    }
  };

  const onContextMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
  };

  return {
    btnRef,
    cancelMidDrag,
    buttonProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onClick,
      onContextMenu,
    },
  };
}

function onNativeTouchStart(e: TouchEvent) {
  e.preventDefault();
}
