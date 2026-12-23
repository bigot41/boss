"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpenCheck, Moon, Plus, X } from "lucide-react";
import { hapticFeedback } from "@/lib/haptics";
import {
  formatCountdown,
  formatSleepDuration,
  isMajorTick,
  SLEEP_MAX,
  SLEEP_MIN,
  SLEEP_STEP,
  sleepTimer,
  snapSleepMinutes,
  timerMinutes,
  useSleepTimer,
} from "@/lib/sleep-timer";
import { HoldPill } from "./HoldPill";
import { TickSlider, type TickLabel } from "./TickSlider";
import { useHoldDrag, type HoldAnchor } from "./useHoldDrag";

const SLEEP_LABELS: TickLabel[] = [
  { value: 5, text: "5m" },
  { value: 30, text: "30m" },
  { value: 60, text: "1h" },
  { value: 90, text: "1h30" },
  { value: 120, text: "2h" },
];

export function SleepTimerButton({
  chapterAnchor,
}: {
  /** Called at click time: the block id that starts the next chapter in the live plan. */
  chapterAnchor: () => string | null;
}) {
  const timer = useSleepTimer();
  const [open, setOpen] = useState(false);
  const counting = timer.kind === "timed" || timer.kind === "fading" || timer.kind === "timed-paused";
  const setMinutes = timerMinutes(timer);
  const [previewMin, setPreviewMin] = useState(() => timer.lastMinutes);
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

  const committedMin = counting ? snapSleepMinutes(setMinutes) : timer.lastMinutes;

  useEffect(() => {
    if (!dragging) {
      setPreviewMin(committedMin);
    }
  }, [dragging, committedMin]);

  const hold = useHoldDrag({
    min: SLEEP_MIN,
    max: SLEEP_MAX,
    step: SLEEP_STEP,
    snap: snapSleepMinutes,
    isMajor: isMajorTick,
    getValue: () => committedMin,
    onTap: () => {
      clearFade();
      setPill((p) => ({ ...p, open: false, leaving: false }));
      setOpen((v) => !v);
    },
    onHoldStart: (start, anchor) => {
      clearFade();
      setOpen(false);
      setPreviewMin(start);
      setDragging(true);
      setPill({ open: true, leaving: false, anchor });
    },
    onPreview: (next, anchorX) => {
      setPreviewMin(next);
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
      setPreviewMin(committedMin);
      setPill((p) => ({ ...p, open: false, leaving: false }));
    },
    onCommit: (next) => sleepTimer.startDuration(next),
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

  const active = timer.kind !== "off";
  const displayMin = counting && !dragging ? snapSleepMinutes(setMinutes) : previewMin;

  const badgeLabel =
    timer.kind === "chapter" ? "Ch" : counting ? formatCountdown(timer.remainingMs) : null;

  return (
    <>
      <button
        ref={hold.btnRef}
        type="button"
        {...hold.buttonProps}
        aria-expanded={open}
        aria-label={active ? `Sleep timer ${badgeLabel}` : "Sleep timer"}
        data-tip="Sleep timer"
        className={`hold-drag-btn flex h-11 min-w-[44px] shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-medium tabular-nums transition-colors hover:bg-lens-hover sm:h-9 sm:min-w-9 sm:px-2 ${
          active ? "bg-[var(--rubric)]/15 text-[var(--rubric)]" : "text-lens-fg/80 hover:text-lens-fg"
        } ${timer.kind === "fading" ? "animate-pulse" : ""}`}
      >
        <Moon size={16} strokeWidth={1.9} aria-hidden />
        {badgeLabel && <span className="leading-none">{badgeLabel}</span>}
      </button>

      <HoldPill
        open={pill.open}
        leaving={pill.leaving}
        anchorX={pill.anchor.x}
        anchorY={pill.anchor.y}
        label={formatSleepDuration(displayMin)}
        value={displayMin}
        min={SLEEP_MIN}
        max={SLEEP_MAX}
        step={SLEEP_STEP}
        isMajor={isMajorTick}
      />

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="sleep-backdrop" onClick={() => setOpen(false)}>
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Sleep timer"
              className="sleep-sheet"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-[12px] font-medium uppercase tracking-[0.08em] text-lens-mute">
                    Sleep timer
                  </p>
                  <p className="mt-1 font-serif text-[34px] leading-none tracking-[-0.02em] tabular-nums text-lens-fg">
                    {timer.kind === "chapter" && !dragging
                      ? "End of chapter"
                      : counting && !dragging
                        ? formatCountdown(timer.remainingMs)
                        : formatSleepDuration(displayMin)}
                  </p>
                  <p className="mt-1.5 text-[12px] text-lens-mute">
                    {timer.kind === "chapter" && !dragging
                      ? "Fades and pauses cleanly at the next chapter"
                      : timer.kind === "fading" && !dragging
                        ? "Fading audio softly before pause…"
                        : timer.kind === "timed-paused" && !dragging
                          ? `Paused with playback · ${formatSleepDuration(setMinutes)} set`
                          : counting && !dragging
                            ? `${formatSleepDuration(setMinutes)} set · fades over final 30s`
                            : "Drag in 5-minute steps · fades out over last 30s"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close sleep timer"
                  className="grid size-8 shrink-0 place-items-center rounded-full text-lens-mute transition-colors hover:bg-lens-hover hover:text-lens-fg"
                >
                  <X size={16} />
                </button>
              </div>

              <TickSlider
                min={SLEEP_MIN}
                max={SLEEP_MAX}
                step={SLEEP_STEP}
                pageStep={15}
                value={displayMin}
                dragging={dragging}
                ariaLabel="Sleep timer duration"
                formatValueText={formatSleepDuration}
                isMajor={isMajorTick}
                labels={SLEEP_LABELS}
                snap={snapSleepMinutes}
                onPreview={(next) => setPreviewMin(next)}
                onCommit={(next) => sleepTimer.startDuration(next)}
                onDraggingChange={(next) => setDragging(next)}
                onActivate={(val) => {
                  if (counting) {
                    sleepTimer.cancel();
                  } else {
                    sleepTimer.startDuration(val);
                    hapticFeedback("confirm");
                  }
                }}
              />

              {/* Actions row: End of chapter + start/extend/off */}
              <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-lens-mute/15 pt-3.5">
                <button
                  type="button"
                  onClick={() => {
                    if (timer.kind === "chapter") {
                      sleepTimer.cancel();
                    } else {
                      sleepTimer.startEndOfChapter(chapterAnchor());
                      hapticFeedback("confirm");
                    }
                  }}
                  aria-pressed={timer.kind === "chapter"}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-colors ${
                    timer.kind === "chapter"
                      ? "bg-[var(--rubric)] text-rubric-fg"
                      : "bg-lens-hover text-lens-fg hover:brightness-95"
                  }`}
                >
                  <BookOpenCheck size={14} strokeWidth={2} />
                  End of chapter
                </button>

                {counting && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        sleepTimer.extend(5);
                        hapticFeedback("confirm");
                      }}
                      className="inline-flex h-9 items-center gap-1 rounded-full bg-lens-hover px-3 text-[12.5px] font-medium tabular-nums text-lens-fg hover:brightness-95"
                    >
                      <Plus size={13} /> 5m
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        sleepTimer.extend(15);
                        hapticFeedback("confirm");
                      }}
                      className="inline-flex h-9 items-center gap-1 rounded-full bg-lens-hover px-3 text-[12.5px] font-medium tabular-nums text-lens-fg hover:brightness-95"
                    >
                      <Plus size={13} /> 15m
                    </button>
                  </>
                )}

                <span className="ml-auto flex items-center gap-2">
                  {active ? (
                    <button
                      type="button"
                      onClick={() => {
                        sleepTimer.cancel();
                        setOpen(false);
                      }}
                      className="inline-flex h-9 items-center rounded-full px-3 text-[12.5px] font-medium text-rubric-text transition-colors hover:bg-lens-hover"
                    >
                      Turn off
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        sleepTimer.startDuration(displayMin);
                        hapticFeedback("confirm");
                      }}
                      className="inline-flex h-9 items-center rounded-full bg-[var(--rubric)] px-4 text-[12.5px] font-medium text-rubric-fg transition-transform active:scale-95"
                    >
                      Set {formatSleepDuration(displayMin)}
                    </button>
                  )}
                </span>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
