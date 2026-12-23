"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RotateCcw, X } from "lucide-react";
import { hapticFeedback } from "@/lib/haptics";
import { HoldPill } from "./HoldPill";
import { TickSlider, type TickLabel } from "./TickSlider";
import { useHoldDrag, type HoldAnchor } from "./useHoldDrag";

export const RATE_MIN = 0.5;
export const RATE_MAX = 2.5;
export const RATE_STEP = 0.1;

export function snapRate(raw: number): number {
  if (!Number.isFinite(raw)) return 1;
  const clamped = Math.min(RATE_MAX, Math.max(RATE_MIN, raw));
  return Math.min(RATE_MAX, Math.max(RATE_MIN, Math.round(clamped * 10) / 10));
}

export function isMajorRate(rate: number): boolean {
  return Math.round(rate * 10) % 5 === 0;
}

export function formatRate(rate: number): string {
  return `${snapRate(rate)}×`;
}

const SPEED_LABELS: TickLabel[] = [
  { value: 0.5, text: "0.5×" },
  { value: 1, text: "1×" },
  { value: 1.5, text: "1.5×" },
  { value: 2, text: "2×" },
  { value: 2.5, text: "2.5×" },
];

export function SpeedButton({
  rate,
  onCommit,
}: {
  rate: number;
  onCommit: (next: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [previewRate, setPreviewRate] = useState(() => snapRate(rate));
  const [dragging, setDragging] = useState(false);
  const [pill, setPill] = useState<{ open: boolean; leaving: boolean; anchor: HoldAnchor }>({
    open: false,
    leaving: false,
    anchor: { x: 0, y: 0 },
  });
  const fadeTimer = useRef<number | null>(null);

  const clearFade = () => {
    if (fadeTimer.current !== null) {
      window.clearTimeout(fadeTimer.current);
      fadeTimer.current = null;
    }
  };

  useEffect(() => () => clearFade(), []);

  useEffect(() => {
    if (!dragging) {
      setPreviewRate(snapRate(rate));
    }
  }, [dragging, rate]);

  const hold = useHoldDrag({
    min: RATE_MIN,
    max: RATE_MAX,
    step: RATE_STEP,
    snap: snapRate,
    isMajor: isMajorRate,
    getValue: () => snapRate(rate),
    onTap: () => {
      clearFade();
      setPill((p) => ({ ...p, open: false, leaving: false }));
      setOpen((v) => !v);
    },
    onHoldStart: (start, anchor) => {
      clearFade();
      setOpen(false);
      setPreviewRate(start);
      setDragging(true);
      setPill({ open: true, leaving: false, anchor });
    },
    onPreview: (next, anchorX) => {
      setPreviewRate(next);
      setPill((p) => (p.open ? { ...p, anchor: { ...p.anchor, x: anchorX } } : p));
    },
    onHoldEnd: () => {
      setDragging(false);
      clearFade();
      setPill((p) => ({ ...p, leaving: true }));
      fadeTimer.current = window.setTimeout(() => {
        fadeTimer.current = null;
        setPill((p) => ({ ...p, open: false, leaving: false }));
      }, 240);
    },
    onHoldCancel: () => {
      clearFade();
      setDragging(false);
      setPreviewRate(snapRate(rate));
      setPill((p) => ({ ...p, open: false, leaving: false }));
    },
    onCommit: (next) => onCommit(snapRate(next)),
  });

  useEffect(() => {
    if (!open && !dragging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        hold.cancelMidDrag();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, dragging, hold.cancelMidDrag]);

  const displayRate = dragging ? previewRate : snapRate(rate);
  const commit = (next: number) => {
    const snapped = snapRate(next);
    setPreviewRate(snapped);
    onCommit(snapped);
  };

  return (
    <>
      <button
        ref={hold.btnRef}
        type="button"
        {...hold.buttonProps}
        aria-expanded={open}
        aria-label={`Playback speed ${formatRate(rate)}`}
        data-tip="Playback speed"
        className="hold-drag-btn flex h-11 min-w-[48px] shrink-0 items-center justify-center rounded-full px-2 text-[13.5px] font-medium tabular-nums transition-colors hover:bg-lens-hover sm:h-9 sm:min-w-[46px] sm:text-[13px]"
      >
        {formatRate(displayRate)}
      </button>

      <HoldPill
        open={pill.open}
        leaving={pill.leaving}
        anchorX={pill.anchor.x}
        anchorY={pill.anchor.y}
        label={formatRate(displayRate)}
        value={displayRate}
        min={RATE_MIN}
        max={RATE_MAX}
        step={RATE_STEP}
        isMajor={isMajorRate}
      />

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="sleep-backdrop" onClick={() => setOpen(false)}>
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Playback speed"
              className="sleep-sheet"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-baseline gap-2.5">
                  <p className="text-[11.5px] font-medium uppercase tracking-[0.08em] text-lens-mute">
                    Speed
                  </p>
                  <p className="font-serif text-[26px] leading-none tracking-[-0.02em] tabular-nums text-lens-fg">
                    {formatRate(displayRate)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close playback speed"
                  className="grid size-8 shrink-0 place-items-center rounded-full text-lens-mute transition-colors hover:bg-lens-hover hover:text-lens-fg"
                >
                  <X size={16} />
                </button>
              </div>

              <TickSlider
                min={RATE_MIN}
                max={RATE_MAX}
                step={RATE_STEP}
                pageStep={0.5}
                value={displayRate}
                dragging={dragging}
                ariaLabel="Playback speed"
                formatValueText={formatRate}
                isMajor={isMajorRate}
                labels={SPEED_LABELS}
                snap={snapRate}
                onPreview={(next) => setPreviewRate(next)}
                onCommit={commit}
                onDraggingChange={(next) => setDragging(next)}
              />

              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-lens-mute/15 pt-3">
                <button
                  type="button"
                  disabled={displayRate === 1}
                  onClick={() => {
                    commit(1);
                    hapticFeedback("confirm");
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-lens-hover px-3 text-[12.5px] font-medium text-lens-fg transition-colors hover:brightness-95 disabled:opacity-45"
                >
                  <RotateCcw size={13} strokeWidth={2} />
                  Reset to 1×
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
