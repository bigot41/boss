"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { ArrowUp, X } from "lucide-react";
import { ARTICLE_QUESTIONS } from "@/lib/actions";
import { startGloss } from "@/lib/ask";
import { useReader } from "./context";
import { useListen } from "./Listen";
import { useStore } from "@/lib/store";

export type ComposerHandle = { focus: () => void };

/**
 * Ask about the whole text. The answer is written in the margin beside the
 * paragraph you were reading when you asked, so it stays where your head was.
 * On phones while reading aloud, the player bar's Ask button opens this as a compact bar above the player.
 */
export const Composer = forwardRef<ComposerHandle, { currentBlock: () => string | null; suggestions?: string[]; hideSuggestions?: boolean; hideOnPhone?: boolean }>(function Composer(
  { currentBlock, suggestions = ARTICLE_QUESTIONS, hideSuggestions = false, hideOnPhone = false },
  ref
) {
  const { ix } = useReader();
  const [q, setQ] = useState("");
  const [focused, setFocused] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const listenActive = useListen((s) => s.status !== "idle");
  /** The round Play button stands beside this on a phone. */
  const canListen = useStore((s) => s.settings.listen);
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => inputRef.current?.focus() }), []);

  useEffect(() => {
    const open = () => {
      setSheetOpen(true);
      requestAnimationFrame(() => inputRef.current?.focus());
    };
    window.addEventListener("gloss:ask", open);
    return () => window.removeEventListener("gloss:ask", open);
  }, []);

  useEffect(() => {
    if (!listenActive && sheetOpen) setSheetOpen(false);
  }, [listenActive, sheetOpen]);

  useEffect(() => {
    if (!sheetOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setSheetOpen(false);
        inputRef.current?.blur();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [sheetOpen]);

  const ask = (question: string) => {
    const text = question.trim();
    if (!text) return;
    startGloss(ix, { at: currentBlock() ?? undefined, action: "ask", question: text });
    setQ("");
    setSheetOpen(false);
    inputRef.current?.blur();
  };

  return (
    <>
      {sheetOpen && (
        <div
          aria-hidden
          className="fixed inset-0 z-[47] bg-black/20 sm:hidden"
          onClick={() => {
            setSheetOpen(false);
            inputRef.current?.blur();
          }}
        />
      )}
      <div
        data-composer-sheet={sheetOpen ? "open" : undefined}
        className={`composer focus-hide pointer-events-none z-30 mt-20 sm:sticky sm:bottom-[max(1.5rem,calc(env(safe-area-inset-bottom)+16px))] ${
          sheetOpen
            ? "max-sm:fixed max-sm:inset-x-3 max-sm:bottom-[calc(var(--dock-b)+132px)] max-sm:z-[49] max-sm:mt-0"
            : `sticky bottom-[max(1rem,calc(env(safe-area-inset-bottom)+12px))] ${listenActive || hideOnPhone ? "max-sm:hidden" : ""}`
        }`}
      >
        {focused && !q && !hideSuggestions && !listenActive && (
          <div className="pointer-events-auto mb-2 flex flex-wrap justify-center gap-1.5" style={{ animation: "rise 0.3s var(--ease-out) both" }}>
            {suggestions.map((s) => (
              <button
                key={s}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => ask(s)}
                className="rounded-full border border-rule bg-raised/95 px-3 py-1.5 text-[12.5px] text-ink-2 shadow-card backdrop-blur transition-colors hover:border-rule-strong hover:text-ink"
              >
                {s}
              </button>
            ))}
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            ask(q);
          }}
          className={`pointer-events-auto mx-auto flex max-w-[34rem] items-center gap-2 rounded-[16px] border bg-raised/95 py-1.5 pl-4 pr-1.5 shadow-pop backdrop-blur-md transition-[border-color,max-width] duration-300 ease-[var(--ease-out)] ${
            focused ? "max-w-[38rem] border-rule-strong" : "border-rule"
          } ${canListen && !sheetOpen ? "max-sm:mr-14" : ""}`}
        >
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setSheetOpen(false);
                inputRef.current?.blur();
              }
            }}
            placeholder="Ask about the whole text"
            aria-label="Ask anything about the whole text"
            className="h-9 min-w-0 flex-1 bg-transparent text-[14.5px] text-ink outline-none focus-visible:outline-none placeholder:text-ink-3 [@media(pointer:coarse)]:h-11"
          />
          {!focused && !q && <kbd className="hidden sm:inline">/</kbd>}
          {sheetOpen && (
            <button
              type="button"
              onClick={() => {
                setSheetOpen(false);
                inputRef.current?.blur();
              }}
              aria-label="Close ask"
              className="grid size-11 shrink-0 place-items-center rounded-[11px] text-ink-3 hover:bg-sunk hover:text-ink sm:hidden"
            >
              <X size={17} strokeWidth={2} />
            </button>
          )}
          <button
            type="submit"
            disabled={!q.trim()}
            aria-label="Ask"
            data-tip="Ask"
            data-tip-kbd={"\u21b5"}
            className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-ink text-bg transition-opacity disabled:opacity-25 [@media(pointer:coarse)]:size-11"
          >
            <ArrowUp size={17} strokeWidth={2.3} />
          </button>
        </form>
      </div>
    </>
  );
});
