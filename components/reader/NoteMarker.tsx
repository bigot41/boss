"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Run } from "@/lib/article";
import { useReader } from "./context";
import "./notes.css";

const W = 340;

function noteRuns(runs: Run[]) {
  return runs.map((r, i) => {
    let n: React.ReactNode = r.text;
    if (r.em) n = <em>{n}</em>;
    if (r.strong) n = <strong>{n}</strong>;
    return <span key={i}>{n}</span>;
  });
}

/**
 * A footnote or endnote marker in the text: a small raised number that opens the note in a popover. The panel is in
 * the document body, not in the paragraph, so it cannot enter the text's selection or its offsets.
 */
export function NoteMarker({ fn, label }: { fn: string; label: string }) {
  const { ix, jumpToBlock } = useReader();
  const note = ix.article.notes?.[fn];
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const place = () => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const w = Math.min(W, window.innerWidth - 16);
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
    const below = window.innerHeight - r.bottom;
    const next = below > 190 || below > r.top ? { left, top: r.bottom + 6 } : { left, bottom: window.innerHeight - r.top + 6 };
    setAt((prev) => {
      if (
        prev &&
        Math.abs(prev.left - next.left) < 1 &&
        (prev.top !== undefined && next.top !== undefined
          ? Math.abs(prev.top - next.top) < 1
          : prev.bottom !== undefined && next.bottom !== undefined
            ? Math.abs(prev.bottom - next.bottom) < 1
            : false)
      ) {
        return prev;
      }
      return next;
    });
  };
  useLayoutEffect(() => {
    if (open) place();
    else setAt(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !btn.current?.contains(t)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
      btn.current?.focus();
    };
    let placeRaf = 0;
    const schedulePlace = () => {
      if (placeRaf) return;
      placeRaf = requestAnimationFrame(() => {
        placeRaf = 0;
        place();
      });
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", schedulePlace, { passive: true });
    window.addEventListener("resize", schedulePlace);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", schedulePlace);
      window.removeEventListener("resize", schedulePlace);
      if (placeRaf) cancelAnimationFrame(placeRaf);
    };
  }, [open]);

  if (!note) return null;
  return (
    <>
      <button
        ref={btn}
        type="button"
        className="fn-ref"
        data-label={label}
        aria-label={`Note ${label}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        contentEditable={false}
        // Reading gestures (tap to read from here, press and hold) must not start from a note.
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      />
      {open &&
        createPortal(
          <div
            ref={panel}
            role="dialog"
            aria-label={`Note ${label}`}
            className="pop fn-pop scroll-thin"
            style={{ left: at?.left ?? 0, top: at?.top, bottom: at?.bottom, width: `min(${W}px, calc(100vw - 16px))`, visibility: at ? "visible" : "hidden", ["--origin" as string]: at?.bottom !== undefined ? "bottom center" : "top center" }}
          >
            <p className="fn-text">{noteRuns(note.runs)}</p>
            {note.block && (
              <button
                type="button"
                className="fn-go"
                onClick={() => {
                  setOpen(false);
                  jumpToBlock(note.block!);
                }}
              >
                Go to note
              </button>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
