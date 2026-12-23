"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, BadgeCheck, Headphones, BookA, Check, Copy, Ellipsis, Eraser, Feather, Highlighter, Lightbulb, PenLine, Scale, Waypoints, type LucideIcon } from "lucide-react";
import { ACTIONS, isShortSelection, type Action } from "@/lib/actions";
import { MARKERS, type Marker } from "@/lib/settings";
import { anchorToRange, selectionToAnchor } from "@/lib/anchor";
import { startGloss } from "@/lib/ask";
import { uid, useStore, type Anchor } from "@/lib/store";
import { useReader } from "./context";
import { blockText } from "@/lib/article";
import {
  applyStructuralEdit,
  canUndoStructuralEdit,
  deleteBlock,
  mergeBlockWithNext,
  mergeBlockWithPrev,
  setBlockType,
  splitBlockAt,
  toggleBlockAside,
  undoStructuralEdit,
  type EditResult,
} from "@/lib/edit-structure";
import { readFromPoint } from "./Listen";
import { TOUCH_CLEAR, type TouchSel } from "./TouchSelect";

type LensState = {
  anchor: Anchor;
  mode: "actions" | "ask" | "note";
  highlightId?: string;
  initial?: string;
  /** Opened on a touch selection (Gloss's own handles), not the browser's. */
  touch?: boolean;
};

const ICONS: Partial<Record<Action, LucideIcon>> = {
  explain: Lightbulb,
  define: BookA,
  simplify: Feather,
  check: BadgeCheck,
  connect: Waypoints,
  counter: Scale,
};

/** Questions people reach for, offered while the box is still empty. */
const STARTERS = {
  word: ["Why this word here?", "Where does it come from?", "Use it in a sentence"],
  passage: ["Give me an example", "Why does it matter?", "What is the evidence?"],
};

/**
 * The selection lens. Select text and it appears; start typing and it becomes
 * a question box; pick an action and the answer is written in the margin.
 */
export type OpenHighlight = { id: string; anchor: Anchor; at: number; note?: boolean };

export function Lens({ rootEl, openHighlight, touch }: { rootEl: HTMLElement | null; openHighlight: OpenHighlight | null; touch?: TouchSel }) {
  const { ix } = useReader();
  const listenOn = useStore((s) => s.settings.listen);
  const [lens, setLens] = useState<LensState | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number; below: boolean; arrow: number; docked: boolean } | null>(null);
  const [draft, setDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const [menu, setMenu] = useState(false);
  const marker = useStore((s) => s.settings.marker);
  const setSettings = useStore((s) => s.setSettings);
  const updateHighlight = useStore((s) => s.updateHighlight);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const draftRef = useRef("");
  draftRef.current = draft;
  const dragging = useRef(false);
  const lensRef = useRef<LensState | null>(null);
  lensRef.current = lens;
  const setUI = useStore((s) => s.setUI);
  const addHighlight = useStore((s) => s.addHighlight);
  const removeHighlight = useStore((s) => s.removeHighlight);

  /** Keeps what was written in note mode: on a highlight, or as a new one. An emptied note is removed. */
  const saveNote = useCallback(() => {
    const l = lensRef.current;
    if (!l || l.mode !== "note") return;
    const note = draftRef.current.trim() || undefined;
    const st = useStore.getState();
    const existing = l.highlightId ? st.highlights[ix.article.id]?.find((h) => h.id === l.highlightId) : undefined;
    if (existing) {
      if ((existing.note ?? undefined) !== note) st.updateHighlight(ix.article.id, existing.id, { note });
    } else if (note) {
      st.addHighlight({ id: uid(), articleId: ix.article.id, anchor: l.anchor, createdAt: Date.now(), color: st.settings.marker, note });
    }
  }, [ix]);

  const close = useCallback(
    (clearSelection = true) => {
      setLens(null);
      setPos(null);
      setDraft("");
      setMenu(false);
      setUI({ pending: null, activeHighlight: null });
      window.dispatchEvent(new Event(TOUCH_CLEAR));
      if (clearSelection) window.getSelection()?.removeAllRanges();
    },
    [setUI]
  );

  // Read the selection after a drag ends or the keyboard changes it.
  useEffect(() => {
    if (!rootEl) return;
    let t: ReturnType<typeof setTimeout> | null = null;
    const evaluate = () => {
      if (lensRef.current?.mode === "ask" || lensRef.current?.mode === "note" || lensRef.current?.touch) return;
      const a = selectionToAnchor(window.getSelection(), rootEl, ix.texts, ix.order);
      if (a) {
        setLens({ anchor: a, mode: "actions" });
        setUI({ activeHighlight: null });
      } else if (lensRef.current && !lensRef.current.highlightId) {
        setLens(null);
        setPos(null);
      }
    };
    const onDown = (e: PointerEvent) => {
      if (boxRef.current?.contains(e.target as Node)) return;
      // A finger never drags a selection here, and a long-press ends in pointercancel, not pointerup.
      dragging.current = e.pointerType !== "touch" && rootEl.contains(e.target as Node);
      // Clicking away from a note keeps it, the way paper would.
      if (lensRef.current?.mode === "note") saveNote();
      if (lensRef.current?.mode === "ask" || lensRef.current?.mode === "note" || lensRef.current?.highlightId) close(false);
    };
    const onUp = () => {
      if (!dragging.current) return;
      dragging.current = false;
      if (t) clearTimeout(t);
      t = setTimeout(evaluate, 10);
    };
    const onSel = () => {
      if (dragging.current) return;
      if (t) clearTimeout(t);
      t = setTimeout(evaluate, 140);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("pointercancel", onUp, true);
    document.addEventListener("selectionchange", onSel);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", onUp, true);
      document.removeEventListener("selectionchange", onSel);
      if (t) clearTimeout(t);
    };
  }, [rootEl, ix, close, saveNote, setUI]);

  // A touch selection (TouchSelect) opens the lens on it; clearing the selection closes it again.
  const touchAnchor = touch?.anchor ?? null;
  useEffect(() => {
    if (touchAnchor) {
      setLens({ anchor: touchAnchor, mode: "actions", touch: true });
      setUI({ activeHighlight: null });
    } else if (lensRef.current?.touch && lensRef.current.mode === "actions") {
      setLens(null);
      setPos(null);
    }
  }, [touchAnchor, setUI]);

  // Clicking an existing highlight opens the lens on it.
  useEffect(() => {
    if (!openHighlight) return;
    window.getSelection()?.removeAllRanges();
    setLens({ anchor: openHighlight.anchor, mode: openHighlight.note ? "note" : "actions", highlightId: openHighlight.id });
    if (openHighlight.note) setDraft(useStore.getState().highlights[ix.article.id]?.find((h) => h.id === openHighlight.id)?.note ?? "");
    setUI({ activeHighlight: openHighlight.id });
  }, [openHighlight, setUI, ix]);

  // Follow the anchor while the page scrolls.
  // keepX: the box only changed size (colour dots, starters), so it stays put sideways.
  const lastX = useRef<number | null>(null);
  const place = useCallback((keepX = false) => {
    const l = lensRef.current;
    const box = boxRef.current;
    if (!l || !box) return;
    const sel = window.getSelection();
    const range = l.mode === "actions" && !l.highlightId && !l.touch && sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : anchorToRange(l.anchor);
    const rects = range ? Array.from(range.getClientRects()).filter((r) => r.width > 0) : [];
    if (!rects.length) return;
    const first = rects[0];
    const lastR = rects[rects.length - 1];
    const vw = window.innerWidth;
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const centerX = rects.length > 1 ? (Math.min(...rects.map((r) => r.left)) + Math.max(...rects.map((r) => r.right))) / 2 : (first.left + first.right) / 2;
    const anchorX = rects.length > 1 ? first.left + Math.min(40, first.width / 2) : centerX;
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    // On touch, a live selection brings the system's own menu, which sits above or below the
    // text depending on the OS version. So the lens docks at the foot of the screen instead.
    if (coarse && l.mode === "actions" && !l.highlightId && !l.touch) {
      const vv = window.visualViewport;
      const x = Math.max(12, (vw - w) / 2);
      setPos({ x, y: (vv ? vv.offsetTop + vv.height : window.innerHeight) - h - 16, below: false, arrow: 0, docked: true });
      return;
    }
    // Above the keyboard on a phone: the visual viewport shrinks when it opens.
    const vv = coarse ? window.visualViewport : null;
    const bottomEdge = vv ? vv.offsetTop + vv.height : window.innerHeight;
    // Gloss's touch handles hang below the selection, so below means clear of them.
    const gap = l.touch ? 40 : 12;
    let below = (coarse && !l.touch) || first.top - h - 12 < 64;
    let y = below ? lastR.bottom + gap : first.top - h - 12;
    if (below && y + h > bottomEdge - 8) {
      below = false;
      y = Math.max(64, first.top - h - 12);
    }
    if (vv && y + h > bottomEdge - 8) y = Math.max(8, bottomEdge - h - 8);
    const ideal = keepX && lastX.current !== null ? lastX.current : (rects.length > 1 ? centerX : anchorX) - w / 2;
    const x = Math.max(12, Math.min(vw - w - 12, ideal));
    lastX.current = ideal;
    const arrowAt = below ? (lastR.left + lastR.right) / 2 : anchorX;
    setPos({ x, y, below, arrow: Math.max(16, Math.min(w - 16, arrowAt - x)), docked: false });
  }, []);

  useLayoutEffect(() => {
    if (!lens) return;
    place();
    const ro = new ResizeObserver(() => place(true));
    if (boxRef.current) ro.observe(boxRef.current);
    const on = () => requestAnimationFrame(() => place(true));
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", on);
    vv?.addEventListener("scroll", on);
    return () => {
      ro.disconnect();
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
      vv?.removeEventListener("resize", on);
      vv?.removeEventListener("scroll", on);
    };
  }, [lens, place]);

  // Docked, the lens takes the place of the composer, which steps aside until it closes.
  const docked = !!pos?.docked;
  useEffect(() => {
    if (!docked) return;
    const root = document.documentElement;
    root.dataset.lensDocked = "";
    return () => {
      delete root.dataset.lensDocked;
    };
  }, [docked]);

  const toAsk = useCallback(
    (initial = "") => {
      const l = lensRef.current;
      if (!l) return;
      setDraft(initial);
      setLens({ ...l, mode: "ask" });
      setMenu(false);
      if (!l.highlightId) setUI({ pending: l.anchor });
      window.getSelection()?.removeAllRanges();
      if (l.touch) window.dispatchEvent(new Event(TOUCH_CLEAR));
    },
    [setUI]
  );

  const toNote = useCallback(() => {
    const l = lensRef.current;
    if (!l) return;
    const existing = l.highlightId ? useStore.getState().highlights[ix.article.id]?.find((h) => h.id === l.highlightId) : undefined;
    setDraft(existing?.note ?? "");
    setLens({ ...l, mode: "note" });
    setMenu(false);
    if (!l.highlightId) setUI({ pending: l.anchor });
    window.getSelection()?.removeAllRanges();
    if (l.touch) window.dispatchEvent(new Event(TOUCH_CLEAR));
  }, [ix, setUI]);

  const asking = lens?.mode === "ask";
  const noting = lens?.mode === "note";
  useLayoutEffect(() => {
    const el = asking ? inputRef.current : noting ? noteRef.current : null;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [asking, noting]);

  // The note box grows with what is written, up to a few lines.
  useLayoutEffect(() => {
    const el = noteRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [draft, noting]);

  // Typing anything while text is selected starts a question.
  useEffect(() => {
    if (!lens || lens.mode !== "actions") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tgt = e.target as HTMLElement;
      if (tgt.closest("input, textarea, [contenteditable]")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (menu) setMenu(false);
        else close();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        toAsk("");
        return;
      }
      if (e.key.length === 1 && e.key !== " ") {
        e.preventDefault();
        e.stopPropagation();
        toAsk(e.key);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [lens, menu, close, toAsk]);

  if (!lens) return null;

  const run = (action: Action, question?: string) => {
    startGloss(ix, { anchor: lens.anchor, action, question });
    close();
  };

  const short = isShortSelection(lens.anchor.quote);
  const primary: Action[] = ["explain", short ? "define" : "simplify"];
  const more: Action[] = [short ? "simplify" : "define", "check", "connect", "counter"];
  const existing = lens.highlightId ? useStore.getState().highlights[ix.article.id]?.find((h) => h.id === lens.highlightId) : undefined;
  const markerColor = MARKERS.find((m) => m.key === marker)?.color;

  // Captions open on the side away from the text, so they never cover what was selected.
  const tipProps = (label: string, hint?: string) => ({
    "data-tip": label,
    "data-tip-hint": hint,
    "data-tip-side": pos?.below ? "bottom" : "top",
  });

  const highlight = (color: Marker) => {
    if (color !== marker) setSettings({ marker: color });
    if (existing) {
      updateHighlight(ix.article.id, existing.id, { color });
    } else {
      addHighlight({ id: uid(), articleId: ix.article.id, anchor: lens.anchor, createdAt: Date.now(), color });
    }
    close();
  };

  const copy = async () => {
    const n = ix.numbers.get(lens.anchor.start.b);
    try {
      await navigator.clipboard.writeText(`\u201c${lens.anchor.quote}\u201d (${ix.article.title}${n ? `, \u00b6${n}` : ""})`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {}
  };

  const style: React.CSSProperties = pos ? { left: pos.x, top: pos.y } : { left: -9999, top: -9999 };
  // While a handle is being dragged the lens steps out of the way.
  if (lens.touch && lens.mode === "actions" && touch?.busy) {
    style.visibility = "hidden";
    style.pointerEvents = "none";
  }
  // The More menu is ~290px tall: with too little room above the bar it opens below instead.
  const menuSide = pos && (pos.below || pos.y < 310) ? "top-[calc(100%+8px)]" : "bottom-[calc(100%+8px)]";
  const starters = short ? STARTERS.word : STARTERS.passage;

  return (
    <div
      ref={boxRef}
      role={lens.mode === "actions" ? "toolbar" : "dialog"}
      aria-label={lens.mode === "ask" ? "Ask about the selection" : lens.mode === "note" ? "A note on the selection" : "Actions for the selection"}
      className="lens fixed z-[60]"
      data-tip-tone="paper"
      style={{ ...style, ["--origin" as string]: pos?.below ? "top center" : "bottom center" }}
      onMouseDown={(e) => {
        const tag = (e.target as HTMLElement).tagName;
        if (tag !== "INPUT" && tag !== "TEXTAREA") e.preventDefault();
      }}
    >
      <div className="relative rounded-[14px] bg-lens p-1 text-lens-fg shadow-pop ring-1 ring-black/5">
        {lens.mode === "actions" && existing?.note && (
          <button
            type="button"
            onClick={toNote}
            className="mb-1 block w-full max-w-[min(420px,calc(100vw-32px))] rounded-[10px] px-3 pb-2 pt-1.5 text-left font-serif text-[14.5px] leading-[1.45] text-lens-fg/90 transition-colors hover:bg-lens-hover"
          >
            <span className="line-clamp-3 whitespace-pre-line">{existing.note}</span>
          </button>
        )}
        {lens.mode === "note" ? (
          <form
            className="lens-morph w-[min(420px,calc(100vw-24px))]"
            onSubmit={(e) => {
              e.preventDefault();
              saveNote();
              close();
            }}
          >
            <textarea
              ref={noteRef}
              value={draft}
              rows={1}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  close();
                } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  saveNote();
                  close();
                }
              }}
              placeholder={existing ? "A note on this highlight" : "A note, in your own words"}
              aria-label="Your note on the selected passage"
              className="block max-h-[168px] min-h-8 w-full resize-none bg-transparent px-3 pt-[7px] font-serif text-[15px] leading-[1.45] text-lens-fg outline-none focus-visible:outline-none placeholder:text-lens-mute"
            />
            <div className="flex items-center justify-between gap-3 pb-0.5 pl-3 pr-0.5 pt-1">
              <span className="text-[11.5px] text-lens-mute pointer-coarse:invisible">
                {"\u21b5"} to keep <span className="opacity-60">{"\u00b7"}</span> Shift {"\u21b5"} new line
              </span>
              <button
                type="submit"
                aria-label="Keep note"
                data-tip="Keep"
                data-tip-kbd={"\u21b5"}
                className="grid size-7 shrink-0 place-items-center rounded-[9px] bg-[var(--rubric)] pointer-coarse:size-9 text-rubric-fg transition-transform active:scale-90"
              >
                <Check size={15} strokeWidth={2.4} />
              </button>
            </div>
          </form>
        ) : lens.mode === "actions" ? (
          <div className="no-scrollbar flex max-w-[calc(100vw-24px)] items-center gap-0.5 overflow-x-auto pointer-coarse:flex-wrap pointer-coarse:justify-center pointer-coarse:overflow-visible">
            <button
              type="button"
              onClick={() => toAsk("")}
              {...tipProps("Ask", "Or just start typing")}
              className="lens-btn group gap-2 pl-3 pr-2.5 font-medium"
            >
              Ask
              <span className="lens-caret" aria-hidden />
            </button>
            {listenOn && (
              <LensIcon
                label="Read aloud from this sentence"
                tip={tipProps("Read from here", "Read aloud from this sentence")}
                onClick={() => {
                  const { b, o } = lens.anchor.start;
                  close();
                  readFromPoint(ix, b, o);
                }}
              >
                <Headphones size={16} strokeWidth={1.8} />
              </LensIcon>
            )}
            <span className="mx-[3px] h-4 w-px shrink-0 bg-lens-mute/30" aria-hidden />
            {primary.map((a) => {
              const Icon = ICONS[a]!;
              return (
                <button key={a} type="button" onClick={() => run(a)} {...tipProps(ACTIONS[a].label, ACTIONS[a].hint)} className="lens-btn group gap-1.5 pl-2.5 pr-3">
                  {/* Narrow phones: the words alone, so Highlight and Note stay on screen. */}
                  <Icon size={15} strokeWidth={1.9} className="text-lens-mute transition-colors group-hover:text-lens-fg max-[430px]:hidden" aria-hidden />
                  {ACTIONS[a].label}
                </button>
              );
            })}
            <button
              type="button"
              aria-label="More actions"
              aria-expanded={menu}
              onClick={() => setMenu((v) => !v)}
              {...tipProps("More", existing ? "Fact-check, related, copy" : "Fact-check, counterpoint, copy")}
              className={`lens-btn w-8 justify-center ${menu ? "bg-lens-hover" : ""}`}
            >
              <Ellipsis size={16} />
            </button>
            <span className="mx-[3px] h-4 w-px shrink-0 bg-lens-mute/30" aria-hidden />

            {existing ? (
              <>
                <div className="flex items-center gap-2 px-2" role="radiogroup" aria-label="Highlight colour">
                  {MARKERS.map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      role="radio"
                      aria-checked={(existing.color ?? "yellow") === m.key}
                      aria-label={`${m.label} highlight`}
                      onClick={() => highlight(m.key)}
                      {...tipProps(m.label)}
                      className={`lens-dot ${(existing.color ?? "yellow") === m.key ? "is-on" : ""}`}
                      style={{ background: m.color }}
                    />
                  ))}
                </div>
                <LensIcon label={existing.note ? "Edit note" : "Add a note"} tip={tipProps(existing.note ? "Edit note" : "Add a note", existing.note ? undefined : "In your own words")} onClick={toNote}>
                  <PenLine size={15} />
                </LensIcon>
                <LensIcon
                  label="Remove highlight"
                  tip={tipProps("Remove highlight")}
                  onClick={() => {
                    removeHighlight(ix.article.id, lens.highlightId!);
                    close();
                  }}
                >
                  <Eraser size={15} />
                </LensIcon>
              </>
            ) : (
              <div className="group/hl flex items-center">
                <LensIcon label="Highlight" tip={tipProps("Highlight", "Hover for colours")} onClick={() => highlight(marker)}>
                  <span className="relative">
                    <Highlighter size={15} />
                    <span aria-hidden className="absolute -bottom-[3px] -right-[3px] size-[7px] rounded-full ring-2 ring-[var(--lens-bg)]" style={{ background: markerColor }} />
                  </span>
                </LensIcon>
                {/* The rings need room: the clip box is padded, and opens to the padded width. */}
                <div className="h-8 w-0 overflow-hidden transition-[width] duration-300 ease-[var(--ease-out)] group-focus-within/hl:w-[94px] group-hover/hl:w-[94px] pointer-coarse:w-[94px] pointer-coarse:overflow-visible">
                  <div className="flex h-full w-[94px] items-center gap-2 px-2">
                  {MARKERS.map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      aria-label={`Highlight in ${m.label.toLowerCase()}`}
                      onClick={() => highlight(m.key)}
                      {...tipProps(m.label)}
                      className={`lens-dot ${m.key === marker ? "is-on" : ""}`}
                      style={{ background: m.color }}
                    />
                  ))}
                  </div>
                </div>
              </div>
            )}
            {/* Beside Highlight, outside its hover group, so reaching for it does not open the colours. */}
            {!existing && (
              <LensIcon label="Add a note" tip={tipProps("Add a note", "In your own words")} onClick={toNote}>
                <PenLine size={15} />
              </LensIcon>
            )}
          </div>
        ) : (
          <form
            className="lens-morph w-[min(500px,calc(100vw-24px))]"
            onSubmit={(e) => {
              e.preventDefault();
              const q = draft.trim();
              if (q) run("ask", q);
            }}
          >
            <div className="flex items-center gap-1.5 pl-3">
              <input
                ref={inputRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    close();
                  }
                }}
                placeholder={short ? "Ask about this word" : "Ask about this passage"}
                aria-label="Your question about the selected passage"
                className="h-8 min-w-0 flex-1 bg-transparent text-[14px] text-lens-fg outline-none focus-visible:outline-none placeholder:text-lens-mute"
              />
              <button
                type="submit"
                disabled={!draft.trim()}
                aria-label="Ask"
                data-tip="Ask"
                data-tip-kbd={"\u21b5"}
                className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-[var(--rubric)] text-rubric-fg transition-[opacity,transform] active:scale-90 disabled:opacity-30"
              >
                <ArrowUp size={16} strokeWidth={2.4} />
              </button>
            </div>
            {!draft && (
              <div className="mt-1 flex flex-wrap gap-1 border-t border-lens-mute/15 px-1 pb-0.5 pt-1.5">
                {starters.map((q, i) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => run("ask", q)}
                    className="lens-starter"
                    style={{ animationDelay: `${60 + i * 40}ms` }}
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}
          </form>
        )}
        {pos && !pos.docked && (
          <span
            aria-hidden
            className="absolute size-2.5 rotate-45 bg-lens"
            style={{ left: pos.arrow - 5, ...(pos.below ? { top: -4 } : { bottom: -4 }) }}
          />
        )}

        {menu && lens.mode === "actions" && (
          <div role="menu" aria-label="More actions" className={`lens-menu absolute right-0 ${menuSide} max-h-[calc(100dvh-24px)] w-[264px] overflow-y-auto rounded-[14px] bg-lens p-1 text-lens-fg shadow-pop ring-1 ring-black/5`}>
            {more.map((a, i) => {
              const Icon = ICONS[a]!;
              return (
                <button
                  key={a}
                  type="button"
                  role="menuitem"
                  onClick={() => run(a)}
                  className="lens-item group flex w-full items-start gap-3 rounded-[10px] px-2.5 py-2 text-left transition-colors hover:bg-lens-hover"
                  style={{ animationDelay: `${i * 30}ms` }}
                >
                  <Icon size={16} strokeWidth={1.9} className="mt-[1px] shrink-0 text-lens-mute transition-colors group-hover:text-[var(--rubric)]" aria-hidden />
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium leading-tight">{ACTIONS[a].label}</span>
                    <span className="mt-0.5 block text-[12px] leading-snug text-lens-mute">{ACTIONS[a].hint}</span>
                  </span>
                </button>
              );
            })}
            <span className="mx-2.5 my-1 block h-px bg-lens-mute/15" aria-hidden />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                void copy();
                setTimeout(() => setMenu(false), 700);
              }}
              className="lens-item group flex w-full items-start gap-3 rounded-[10px] px-2.5 py-2 text-left transition-colors hover:bg-lens-hover"
              style={{ animationDelay: `${more.length * 30}ms` }}
            >
              {copied ? (
                <Check size={16} strokeWidth={1.9} className="mt-[1px] shrink-0 text-[var(--rubric)]" aria-hidden />
              ) : (
                <Copy size={16} strokeWidth={1.9} className="mt-[1px] shrink-0 text-lens-mute transition-colors group-hover:text-[var(--rubric)]" aria-hidden />
              )}
              <span className="min-w-0">
                <span className="block text-[13px] font-medium leading-tight">{copied ? "Copied" : "Copy quote"}</span>
                <span className="mt-0.5 block text-[12px] leading-snug text-lens-mute">With the title and paragraph number</span>
              </span>
            </button>
            {ix.article.origin !== "sample" && (() => {
              const targetId = lens.anchor.start.b;
              const bIdx = ix.article.blocks.findIndex((b) => b.id === targetId);
              const blk = bIdx >= 0 ? ix.article.blocks[bIdx] : undefined;
              if (!blk) return null;
              const bLen = blockText(blk).length;
              const sameBlk = lens.anchor.start.b === lens.anchor.end.b;
              const canSplit = sameBlk && lens.anchor.start.o > 2 && lens.anchor.start.o < bLen - 2 && blk.type === "p";
              const prevBlk = bIdx > 0 ? ix.article.blocks[bIdx - 1] : undefined;
              const nextBlk = bIdx + 1 < ix.article.blocks.length ? ix.article.blocks[bIdx + 1] : undefined;
              const canMergePrev = Boolean(prevBlk && (prevBlk.type === "p" || prevBlk.type === "quote") && (blk.type === "p" || blk.type === "quote"));
              const canMergeNext = Boolean(nextBlk && (nextBlk.type === "p" || nextBlk.type === "quote") && (blk.type === "p" || blk.type === "quote"));
              const doEdit = async (fn: (a: typeof ix.article) => EditResult) => {
                setMenu(false);
                await applyStructuralEdit(ix.article.id, fn);
                close();
              };
              const doUndo = async () => {
                setMenu(false);
                await undoStructuralEdit(ix.article.id);
                close();
              };
              const itemCls = "flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-lens-fg transition-colors hover:bg-lens-hover disabled:pointer-events-none";
              return (
                <div
                  className={`mt-1 border-t border-lens-mute/15 pt-1.5 pb-0.5 ${ix.article.importState ? "opacity-50" : ""}`}
                  title={ix.article.importState ? "Available once the rest of the book has loaded." : undefined}
                >
                  <p className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-[0.06em] text-lens-mute">Fix layout</p>
                  {blk.type !== "h2" && blk.type !== "figure" && blk.type !== "table" && (
                    <button type="button" role="menuitem" onClick={() => void doEdit((a) => setBlockType(a, blk.id, "h2"))} disabled={ix.article.importState !== undefined} className={itemCls}>
                      Make chapter (H2)
                    </button>
                  )}
                  {blk.type !== "h3" && blk.type !== "figure" && blk.type !== "table" && (
                    <button type="button" role="menuitem" onClick={() => void doEdit((a) => setBlockType(a, blk.id, "h3"))} disabled={ix.article.importState !== undefined} className={itemCls}>
                      Make section (H3)
                    </button>
                  )}
                  {blk.type !== "p" && blk.type !== "figure" && blk.type !== "table" && (
                    <button type="button" role="menuitem" onClick={() => void doEdit((a) => setBlockType(a, blk.id, "p"))} disabled={ix.article.importState !== undefined} className={itemCls}>
                      Make paragraph
                    </button>
                  )}
                  {blk.type !== "quote" && blk.type !== "figure" && blk.type !== "table" && (
                    <button type="button" role="menuitem" onClick={() => void doEdit((a) => setBlockType(a, blk.id, "quote"))} disabled={ix.article.importState !== undefined} className={itemCls}>
                      Make quote
                    </button>
                  )}
                  {canMergePrev && (
                    <button type="button" role="menuitem" onClick={() => void doEdit((a) => mergeBlockWithPrev(a, blk.id))} disabled={ix.article.importState !== undefined} className={itemCls}>
                      Merge with previous
                    </button>
                  )}
                  {canMergeNext && (
                    <button type="button" role="menuitem" onClick={() => void doEdit((a) => mergeBlockWithNext(a, blk.id))} disabled={ix.article.importState !== undefined} className={itemCls}>
                      Merge with next
                    </button>
                  )}
                  {canSplit && (
                    <button type="button" role="menuitem" onClick={() => void doEdit((a) => splitBlockAt(a, blk.id, lens.anchor.start.o))} disabled={ix.article.importState !== undefined} className={itemCls}>
                      Split paragraph here
                    </button>
                  )}
                  <button type="button" role="menuitem" onClick={() => void doEdit((a) => toggleBlockAside(a, blk.id))} disabled={ix.article.importState !== undefined} className={itemCls}>
                    <span>{blk.aside ? "Include in read-aloud" : "Skip in read-aloud"}</span>
                  </button>
                  <button type="button" role="menuitem" onClick={() => void doEdit((a) => deleteBlock(a, blk.id))} disabled={ix.article.importState !== undefined} className={`${itemCls} text-rubric-text`}>
                    Remove block
                  </button>
                  {canUndoStructuralEdit(ix.article.id) && (
                    <button type="button" role="menuitem" onClick={() => void doUndo()} disabled={ix.article.importState !== undefined} className={itemCls}>
                      Undo layout edit
                    </button>
                  )}
                </div>
              );
            })()}
          </div>
        )}

      </div>
    </div>
  );
}

function LensIcon({
  label,
  onClick,
  tip,
  children,
}: {
  label: string;
  onClick: () => void;
  tip?: Record<string, string | undefined>;
  children: React.ReactNode;
}) {
  return (
    <button type="button" aria-label={label} onClick={onClick} {...tip} className="lens-btn w-8 justify-center text-lens-fg/85 hover:text-lens-fg">
      {children}
    </button>
  );
}
