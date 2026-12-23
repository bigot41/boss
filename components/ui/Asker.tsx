"use client";

import { Check } from "lucide-react";
import { useEffect, useRef } from "react";
import { useAsk, type Question } from "@/lib/question";

/** Draws the question asked through lib/question.ts: a sheet from the bottom on a phone, a small panel in the middle elsewhere. */
export function Asker() {
  const q = useAsk((s) => s.q);

  // Heard before the panels underneath, which close on Esc too. Added once, so it is ahead of theirs.
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      const open = useAsk.getState().q;
      if (!open || e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      open.answer(null);
    };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, []);

  return q && <Sheet key={q.title} q={q} />;
}

function Sheet({ q }: { q: Question }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = ref.current!;
    const before = document.activeElement as HTMLElement | null;
    el.showModal();
    const first = el.querySelector<HTMLElement>("[data-first]");
    first?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: "nearest" });
    // A press in here is not a press outside the panel that asked.
    const keep = (e: Event) => e.stopPropagation();
    el.addEventListener("pointerdown", keep);
    return () => {
      el.removeEventListener("pointerdown", keep);
      el.close();
      before?.focus?.({ preventScroll: true });
    };
  }, []);

  const step = (e: React.KeyboardEvent) => {
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")];
    all[(all.indexOf(document.activeElement as HTMLElement) + by + all.length) % all.length]?.focus();
  };

  return (
    <dialog
      ref={ref}
      className="ask"
      aria-modal
      aria-label={q.title}
      onCancel={(e) => {
        e.preventDefault();
        q.answer(null);
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => e.target === e.currentTarget && q.answer(null)}
    >
      <div className="ask-in">
        <h2 className="ask-title">{q.title}</h2>
        {q.body && <p className="ask-body">{q.body}</p>}
        {q.kind === "pick" ? (
          <div role="radiogroup" aria-label={q.title} className="ask-list scroll-thin" onKeyDown={step}>
            {q.options.map((o) => {
              const on = o.value === q.current;
              return (
                <button key={o.value} type="button" role="radio" aria-checked={on} data-first={on || undefined} className="ask-option" onClick={() => q.answer(o.value)}>
                  {o.icon}
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                  {on && <Check size={18} strokeWidth={2.4} aria-hidden />}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="ask-acts">
            {q.no && (
              <button type="button" className="ask-btn" data-first onClick={() => q.answer(null)}>
                {q.no}
              </button>
            )}
            <button type="button" className="ask-btn is-main" data-danger={q.danger || undefined} data-first={q.no ? undefined : true} onClick={() => q.answer("yes")}>
              {q.yes}
            </button>
          </div>
        )}
      </div>
    </dialog>
  );
}
