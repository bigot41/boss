"use client";

import { useMemo } from "react";
import { createPortal } from "react-dom";

export type HoldPillProps = {
  open: boolean;
  leaving: boolean;
  anchorX: number;
  anchorY: number;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  isMajor: (v: number) => boolean;
};

/**
 * Compact floating pill HUD shown above the thumb during a hold-drag gesture.
 * No sheet, no backdrop, pointer-events: none; clamped inside the viewport.
 */
export function HoldPill({
  open,
  leaving,
  anchorX,
  anchorY,
  label,
  value,
  min,
  max,
  step,
  isMajor,
}: HoldPillProps) {
  const ticks = useMemo(() => {
    const count = Math.round((max - min) / step);
    return Array.from({ length: count + 1 }, (_, i) => {
      const v = Number((min + i * step).toFixed(4));
      return { v, major: isMajor(v) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [min, max, step]);

  if (!open || typeof document === "undefined") return null;

  const vw = window.innerWidth;
  const pillHalf = 84;
  const left = Math.min(Math.max(anchorX, pillHalf + 12), Math.max(pillHalf + 12, vw - pillHalf - 12));
  const top = Math.max(64, anchorY - 14);
  const span = Math.max(step, max - min);
  const pct = Math.min(100, Math.max(0, ((value - min) / span) * 100));

  return createPortal(
    <div
      data-hold-pill
      data-leaving={leaving || undefined}
      role="status"
      aria-live="polite"
      className="hold-pill"
      style={{ left, top }}
    >
      <span className="hold-pill-val tabular-nums">{label}</span>
      <span className="hold-pill-track" aria-hidden="true">
        <span className="hold-pill-fill" style={{ width: `${pct}%` }} />
        <span className="hold-pill-ticks">
          {ticks.map((t) => {
            const pos = ((t.v - min) / span) * 100;
            return (
              <span
                key={t.v}
                className={`hold-pill-tick${t.major ? " is-major" : ""}${t.v <= value ? " is-lit" : ""}`}
                style={{ left: `${pos}%` }}
              />
            );
          })}
        </span>
      </span>
    </div>,
    document.body
  );
}
