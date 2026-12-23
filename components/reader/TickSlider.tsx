"use client";

import { useMemo, useRef, useState } from "react";
import { hapticFeedback } from "@/lib/haptics";

function stepDecimals(step: number): number {
  const s = String(step);
  const i = s.indexOf(".");
  return i === -1 ? 0 : s.length - i - 1;
}

function defaultSnap(raw: number, min: number, max: number, step: number, decimals: number): number {
  if (!Number.isFinite(raw)) return min;
  const clamped = Math.min(max, Math.max(min, raw));
  const stepped = Math.round((clamped - min) / step) * step + min;
  const rounded = decimals > 0 ? Number(stepped.toFixed(decimals)) : Math.round(stepped);
  return Math.min(max, Math.max(min, rounded));
}

export type TickLabel = {
  value: number;
  text: string;
};

export type TickSliderProps = {
  min: number;
  max: number;
  step: number;
  /** Large step for PageUp / PageDown (defaults to step * 3). */
  pageStep?: number;
  value: number;
  /** External drag state (e.g. from a hold-and-drag gesture on the trigger button). */
  dragging?: boolean;
  ariaLabel: string;
  formatValueText: (value: number) => string;
  isMajor: (value: number) => boolean;
  labels: TickLabel[];
  snap?: (raw: number) => number;
  /** Called during pointer drags and keyboard steps for live preview updates. */
  onPreview?: (value: number) => void;
  /** Called once on release, keyboard step, or label click. */
  onCommit: (value: number) => void;
  /** Notifies the parent when the slider's own pointer drag starts or ends. */
  onDraggingChange?: (dragging: boolean) => void;
  /** Optional Enter/Space handler (defaults to committing the current value with confirm haptic). */
  onActivate?: (value: number) => void;
};

export function TickSlider({
  min,
  max,
  step,
  pageStep,
  value,
  dragging = false,
  ariaLabel,
  formatValueText,
  isMajor,
  labels,
  snap,
  onPreview,
  onCommit,
  onDraggingChange,
  onActivate,
}: TickSliderProps) {
  const railRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const lastHapticRef = useRef(value);
  const [internalDragging, setInternalDragging] = useState(false);

  const decimals = useMemo(() => stepDecimals(step), [step]);
  const snapValue = (raw: number) =>
    snap ? snap(raw) : defaultSnap(raw, min, max, step, decimals);

  const ticks = useMemo(() => {
    const count = Math.round((max - min) / step);
    return Array.from({ length: count + 1 }, (_, i) => {
      const raw = min + i * step;
      return snap ? snap(raw) : defaultSnap(raw, min, max, step, decimals);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [min, max, step, decimals]);

  const span = Math.max(step, max - min);
  const pct = Math.min(100, Math.max(0, ((value - min) / span) * 100));
  const isDragging = dragging || internalDragging;
  const bigStep = pageStep ?? step * 3;

  const previewStep = (raw: number) => {
    const next = snapValue(raw);
    if (next !== lastHapticRef.current) {
      lastHapticRef.current = next;
      hapticFeedback(isMajor(next) ? "major" : "tick");
    }
    onPreview?.(next);
    return next;
  };

  const clientXToValue = (clientX: number): number => {
    const rail = railRef.current;
    if (!rail) return value;
    const r = rail.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - r.left) / Math.max(1, r.width)));
    return snapValue(min + ratio * (max - min));
  };

  const setDrag = (next: boolean) => {
    draggingRef.current = next;
    setInternalDragging(next);
    onDraggingChange?.(next);
  };

  const releaseCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    lastHapticRef.current = value;
    setDrag(true);
    previewStep(clientXToValue(e.clientX));
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    previewStep(clientXToValue(e.clientX));
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const picked = previewStep(clientXToValue(e.clientX));
    setDrag(false);
    releaseCapture(e);
    onCommit(picked);
    hapticFeedback("confirm");
  };

  /** A cancelled gesture (scroll takeover, lost capture) commits nothing. */
  const onPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    setDrag(false);
    releaseCapture(e);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    let delta = 0;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") delta = step;
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") delta = -step;
    else if (e.key === "PageUp") delta = bigStep;
    else if (e.key === "PageDown") delta = -bigStep;
    else if (e.key === "Home") delta = min - value;
    else if (e.key === "End") delta = max - value;
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (onActivate) {
        onActivate(value);
      } else {
        onCommit(value);
        hapticFeedback("confirm");
      }
      return;
    }
    if (!delta) return;
    e.preventDefault();
    const next = previewStep(value + delta);
    onCommit(next);
  };

  return (
    <div className="mt-6 select-none">
      <div
        ref={railRef}
        role="slider"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={formatValueText(value)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onKeyDown={onKeyDown}
        className="sleep-slider-hit"
      >
        <div className="sleep-slider-track">
          <div className="sleep-slider-fill" style={{ width: `${pct}%` }} />
          <div className="sleep-slider-ticks" aria-hidden="true">
            {ticks.map((v) => {
              const pos = ((v - min) / span) * 100;
              const major = isMajor(v);
              const lit = v <= value;
              return (
                <span
                  key={v}
                  className={`sleep-tick${major ? " is-major" : ""}${lit ? " is-lit" : ""}`}
                  style={{ left: `${pos}%` }}
                />
              );
            })}
          </div>
          <div
            className={`sleep-slider-thumb${isDragging ? " is-dragging" : ""}`}
            style={{ left: `${pct}%` }}
          />
        </div>
      </div>

      <div className="sleep-slider-labels" aria-hidden="true">
        {labels.map((lbl) => {
          const pos = ((lbl.value - min) / span) * 100;
          return (
            <button
              key={lbl.value}
              type="button"
              tabIndex={-1}
              onClick={() => {
                const v = previewStep(lbl.value);
                onCommit(v);
                hapticFeedback("confirm");
              }}
              className="sleep-label-btn"
              style={{ left: `${pos}%` }}
            >
              {lbl.text}
            </button>
          );
        })}
      </div>
    </div>
  );
}
