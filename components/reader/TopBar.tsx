"use client";

import { useEffect, useRef, useState } from "react";
import { Keyboard, NotebookPen } from "lucide-react";
import { Account } from "@/components/account/Account";
import { Lockup } from "@/components/brand/Boss";
import { ListenButton, ListenShelfLink } from "./Listen";
import { Contents } from "./Contents";
import { SettingsMenu } from "@/components/ui/SettingsMenu";
import { barBtn } from "@/components/ui/Popover";
import { useGlosses, useHighlights, useStore } from "@/lib/store";
import { useReader, useReaderPos } from "./context";
import { page } from "./window";

export function TopBar({ listenFrom }: { listenFrom: () => string | null }) {
  const { ix, jumpTo, toTop } = useReader();
  const current = useReaderPos((s) => s.current);
  const pastTitle = useReaderPos((s) => s.pastTitle);
  const currentN = current ? ix.numbers.get(current) ?? null : null;
  const [hidden, setHidden] = useState(false);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [peek, setPeek] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const focusMode = useStore((s) => s.focusMode);
  const barRef = useRef<HTMLSpanElement>(null);
  const notebookOpen = useStore((s) => s.notebookOpen);
  const setUI = useStore((s) => s.setUI);
  const brief = useStore((s) => s.briefs[ix.article.id]);
  const count = useGlosses(ix.article.id).length + useHighlights(ix.article.id).length;

  useEffect(() => {
    const onPop = (e: Event) => setPopoverOpen(Boolean((e as CustomEvent<boolean>).detail));
    window.addEventListener("gloss:popover", onPop);
    return () => window.removeEventListener("gloss:popover", onPop);
  }, []);

  // Tuck away while reading down, come back the moment the reader scrolls up (with hysteresis to avoid flicker).
  // The progress hairline is written straight to the DOM with cached scroll height: no forced reflow per frame.
  useEffect(() => {
    let last = window.scrollY;
    let accum = 0;
    let lastLift = page.lift;
    let maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    let raf = 0;
    // How far through the text: a long book's page leaves some of it out above and below (page in ./window).
    const done = (y: number) => {
      const total = maxScroll + page.lift + page.below;
      return total > 0 ? Math.min(1, (y + page.lift) / total) : 0;
    };
    const recalc = () => {
      maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      if (barRef.current) barRef.current.style.transform = `scaleX(${done(window.scrollY)})`;
    };
    const update = () => {
      raf = 0;
      const y = window.scrollY;
      if (barRef.current) barRef.current.style.transform = `scaleX(${done(y)})`;
      const s = y > 8;
      setScrolled((prev) => (prev === s ? prev : s));
      // The reader re-based a long book's page (scrolled by what it now leaves out above): not the reader scrolling.
      if (page.lift !== lastLift) {
        lastLift = page.lift;
        last = y;
        accum = 0;
        return;
      }
      // Don't hide or snap the bar while a menu/popover is open.
      if (document.documentElement.hasAttribute("data-popover-open")) {
        last = y;
        accum = 0;
        return;
      }
      const dy = y - last;
      last = y;
      if (y <= 120) {
        accum = 0;
        setHidden((prev) => (prev ? false : prev));
        return;
      }
      if ((dy > 0 && accum < 0) || (dy < 0 && accum > 0)) accum = 0;
      accum += dy;
      if (accum >= 24 && y > 240) {
        accum = 0;
        setHidden((prev) => (prev ? prev : true));
        setScrolledUp((prev) => (prev ? false : prev));
      } else if (accum <= -14) {
        accum = 0;
        setHidden((prev) => (prev ? false : prev));
        setScrolledUp((prev) => (prev ? prev : true));
      }
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    let roTimer: ReturnType<typeof setTimeout> | null = null;
    const onResize = () => {
      if (roTimer) clearTimeout(roTimer);
      roTimer = setTimeout(() => {
        roTimer = null;
        recalc();
      }, 250);
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(document.documentElement);
    recalc();
    update();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", recalc);
    window.addEventListener("gloss:settled", recalc);
    window.addEventListener("gloss:window", recalc);
    return () => {
      ro.disconnect();
      if (roTimer) clearTimeout(roTimer);
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", recalc);
      window.removeEventListener("gloss:settled", recalc);
      window.removeEventListener("gloss:window", recalc);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  // In focus mode the bar stays away until the pointer touches the top edge,
  // and leaves again once it moves down past the bar. Touch: scroll up.
  useEffect(() => {
    if (!focusMode) return;
    setPeek(false);
    setScrolledUp(false);
    const move = (e: PointerEvent) => {
      if (e.pointerType === "mouse") setPeek((p) => e.clientY < (p ? 96 : 12));
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => window.removeEventListener("pointermove", move);
  }, [focusMode]);

  const tucked = focusMode ? !peek && !scrolledUp && !notebookOpen && !popoverOpen : hidden && !notebookOpen && !popoverOpen;
  const tuckedRef = useRef(tucked);
  tuckedRef.current = tucked;

  // Phone: with the bar tucked away, a tap where it lives brings it back (and does nothing else),
  // so reaching for Contents never means scrolling up first.
  useEffect(() => {
    const tap = (e: MouseEvent) => {
      // A real finger tap only: keyboard, Enter-in-a-form and code clicks have no pointer and sit at y 0.
      if (!tuckedRef.current || !e.isTrusted || e.detail === 0 || (e as PointerEvent).pointerType !== "touch") return;
      if (document.documentElement.classList.contains("gloss-picking")) return;
      if ((e.target as HTMLElement).closest?.(".lens, [data-resume], [data-toast], [data-listen-bar], [data-reader-stuck], [role=dialog], [role=menu]")) return;
      const h = document.querySelector<HTMLElement>("header[data-topbar]")?.offsetHeight ?? 60;
      if (e.clientY > h) return;
      e.preventDefault();
      e.stopPropagation();
      setHidden(false);
      setScrolledUp(true);
    };
    window.addEventListener("click", tap, true);
    return () => window.removeEventListener("click", tap, true);
  }, []);

  const section = (() => {
    if (brief?.status !== "ready" || currentN === null) return null;
    let s: { title: string; start: number } | null = null;
    for (const x of brief.data.sections) if (x.start <= currentN) s = x;
    return s;
  })();

  return (
    <header
      data-topbar
      data-tucked={tucked ? "true" : undefined}
      className={`topbar fixed inset-x-0 top-0 h-[var(--topbar-h)] pt-[var(--sat)] ${
        popoverOpen ? "z-[60]" : "z-40"
      } ${tucked ? "is-tucked" : ""} ${scrolled ? "border-b border-rule bg-bg/85 backdrop-blur-md" : "border-b border-transparent"}`}
    >
      <div className="mx-auto flex h-full max-w-[1400px] items-center justify-between gap-2 pl-[max(12px,env(safe-area-inset-left,0px))] pr-[max(12px,env(safe-area-inset-right,0px))] sm:gap-4 sm:px-6 lg:grid lg:grid-cols-[1fr_minmax(0,auto)_1fr]">
        <div className="shrink-0 justify-self-start">
          <Lockup />
        </div>

        {/* Always a spacer; the running title shows in it from tablet width up. */}
        <div className={`hidden min-w-0 justify-center transition-opacity duration-300 lg:flex ${pastTitle ? "opacity-100" : "pointer-events-none opacity-0"}`}>
          <div className="flex h-9 min-w-0 max-w-[560px] items-center gap-2 text-[13.5px]">
            <button
              type="button"
              onClick={toTop}
              className="min-w-0 truncate rounded-full px-2.5 py-1.5 font-serif text-[16px] leading-none text-ink transition-colors hover:bg-sunk"
              data-tip="Back to the top"
            >
              {ix.article.title}
            </button>
            {section && (
              <>
                <span className="h-3.5 w-px shrink-0 bg-rule-strong" aria-hidden />
                <button
                  type="button"
                  onClick={() => jumpTo(section.start, { flash: false })}
                  data-tip="Go to the start of this part"
                  className="min-w-0 truncate rounded-full px-2 py-1.5 leading-none text-ink-3 hover:bg-sunk hover:text-ink"
                >
                  {section.title}
                </button>
              </>
            )}
          </div>
        </div>

        <nav aria-label="Reader tools" className="flex shrink-0 items-center gap-0.5 justify-self-end sm:gap-1">
          <span className="hidden sm:block">
            <button type="button" className={barBtn} onClick={() => setUI({ shortcutsOpen: true })} aria-label="Keyboard shortcuts" data-tip="Shortcuts" data-tip-kbd="?">
              <Keyboard size={17} strokeWidth={1.8} />
            </button>
          </span>
          <Contents />
          <ListenButton from={listenFrom} />
          <ListenShelfLink />
          <SettingsMenu />
          <button
            type="button"
            className={`${barBtn} relative shrink-0 sm:!px-3 max-sm:!px-0 ${notebookOpen ? "bg-sunk text-ink" : ""}`}
            onClick={() => setUI({ notebookOpen: !notebookOpen })}
            aria-pressed={notebookOpen}
            aria-label="Notebook"
            data-tip={notebookOpen ? "Close notebook" : "Your notes and highlights"}
            data-tip-kbd="N"
          >
            <NotebookPen size={16} strokeWidth={1.8} />
            <span className="hidden sm:inline">Notebook</span>
            {count > 0 && (
              <span className="min-w-[16px] rounded-full bg-[var(--rubric)] px-1 text-center text-[10px] font-semibold leading-[16px] tabular-nums text-rubric-fg max-sm:absolute max-sm:right-0.5 max-sm:top-1 sm:min-w-[18px] sm:px-1.5 sm:text-[11px] sm:leading-[18px]">{count}</span>
            )}
          </button>
          <Account />
        </nav>
      </div>
      <span ref={barRef} aria-hidden className="absolute inset-x-0 -bottom-px h-[2px] origin-left bg-[var(--rubric)] opacity-80" style={{ transform: "scaleX(0)" }} />
    </header>
  );
}
