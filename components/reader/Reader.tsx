"use client";

import Link from "@/components/ui/AppLink";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ArrowUpRight, X } from "lucide-react";
import { blockEl, selectBlock, spanIn } from "@/lib/anchor";
import { displayArticle, readingMinutes, titleClass, type Article } from "@/lib/article";
import { ARTICLE_QUESTIONS } from "@/lib/actions";
import { fetchBrief } from "@/lib/ask";
import { indexArticle, type DocIndex } from "@/lib/doc";
import { fetchText, pullNow } from "@/lib/sync";
import { openDoc, useGlosses, useHighlights, useStore, type Anchor } from "@/lib/store";
import { goBack } from "@/lib/route";
import { applySettings } from "@/lib/settings";
import { BossWordmark } from "@/components/brand/Boss";
import { Block, type Mark } from "./Block";
import { Brief } from "./Brief";
import { Reformat } from "./Reformat";
import { ImportTail } from "./ImportTail";
import { partialPct } from "@/lib/progressive";
import { Composer, type ComposerHandle } from "./Composer";
import { ReaderContext, useMedia, useReader, useReaderPos, type ReaderApi } from "./context";
import { GlossCard } from "./GlossCard";
import { Lens, type OpenHighlight } from "./Lens";
import { TouchSelect, type TouchSel } from "./TouchSelect";
import { ListenBar, ListenFab, stopListening, useListen } from "./Listen";
import { ResumeCard, type Resume } from "./Resume";
import { SignInNudge } from "@/components/account/SignInNudge";
import { Margin } from "./Margin";
import { Notebook } from "./Notebook";
import { Peek, Shortcuts, Toast } from "./Overlays";
import { Rail } from "./Rail";
import { TopBar } from "./TopBar";
import { syncFollowScroll } from "./follow";
import { BOTTOM_MAX, indexAtY, isBlank, liftFor, OVERSCAN_AFTER, OVERSCAN_BEFORE, page, windowAround, windowForNewLength } from "./window";

const VIRTUAL_THRESHOLD = 250;
const SHIFT_MARGIN = 18;

/** Heuristic per-block height (px) for unmounted blocks so spacer heights and scrollbar ratio stay close before measurement. */
function estimateBlockHeights(blocks: Article["blocks"], texts: Map<string, string>, size: number, width: number): Float64Array {
  const s = size || 19;
  const cpl = Math.max(24, Math.floor(Math.max(280, width) / (s * 0.48)));
  const lh = s * 1.66;
  const gap = s * 1.05;
  const out = new Float64Array(blocks.length);
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === "h2") {
      const len = (texts.get(b.id) ?? "").length;
      const lines = Math.max(1, Math.ceil(len / Math.max(18, cpl * 0.72)));
      out[i] = Math.round(s * 2.7 + lines * (s * 1.5 * 1.25));
    } else if (b.type === "h3") {
      const len = (texts.get(b.id) ?? "").length;
      const lines = Math.max(1, Math.ceil(len / Math.max(20, cpl * 0.85)));
      out[i] = Math.round(s * 2.1 + lines * (s * 1.08 * 1.3));
    } else if (b.type === "figure") {
      out[i] = 280;
    } else if (b.type === "table") {
      out[i] = 220;
    } else if (b.type === "pre") {
      const len = (texts.get(b.id) ?? "").length;
      const lines = Math.max(2, Math.ceil(len / Math.max(28, cpl * 1.2)));
      out[i] = Math.round(lines * (s * 0.74 * 1.6) + s * 2.4);
    } else {
      const len = (texts.get(b.id) ?? "").length;
      const lines = Math.max(1, Math.ceil(Math.max(1, len) / cpl));
      out[i] = Math.round(lines * lh + gap);
    }
  }
  return out;
}

function rebuildOffsets(heights: Float64Array, offsets: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < heights.length; i++) {
    offsets[i] = sum;
    sum += heights[i];
  }
  offsets[heights.length] = sum;
  return sum;
}

/** One book. `id` is null only for the moment before the saved page learns its own address. */
export function Reader({ id }: { id: string | null }) {
  const [article, setArticle] = useState<Article | null>(null);
  const [missing, setMissing] = useState(false);
  const hydrate = useStore((s) => s.hydrate);
  // A text renamed on the shelf keeps its new name here too.
  const renamed = useStore((s) => s.library.find((x) => x.id === id)?.title);
  const shown = useMemo(() => (article ? displayArticle(renamed && renamed !== article.title ? { ...article, title: renamed } : article) : null), [article, renamed]);

  useEffect(() => {
    hydrate();
    applySettings(useStore.getState().settings);
    if (!id) return;
    let cancelled = false;
    // Not on this device: it may be in the reader's account, fetched now when online.
    void openDoc(id)
      .then((a) => a ?? (navigator.onLine ? fetchText(id) : null))
      .then((a) => {
        if (cancelled) return;
        if (a) setArticle(a);
        else setMissing(true);
      });
    return () => {
      cancelled = true;
    };
  }, [hydrate, id]);

  // The text was read again (more carefully, or a page in the background): show the new reading in
  // place. Scroll anchoring alone did not hold when a page above the reader was swapped, so the
  // first block on screen that survives the swap is kept exactly where it was.
  const keep = useRef<{ id: string; top: number } | null>(null);
  useEffect(() => {
    const replaced = (e: Event) => {
      const next = (e as CustomEvent<Article>).detail;
      if (next?.id !== id) return;
      const survives = new Set(next.blocks.map((b) => b.id));
      const el = Array.from(document.querySelectorAll<HTMLElement>(".prose-read [data-block]")).find(
        (x) => x.getBoundingClientRect().bottom > 0 && survives.has(x.dataset.block ?? "")
      );
      keep.current = el ? { id: el.dataset.block!, top: el.getBoundingClientRect().top } : null;
      setArticle(next);
    };
    window.addEventListener("gloss:text-replaced", replaced);
    return () => window.removeEventListener("gloss:text-replaced", replaced);
  }, [id]);
  useLayoutEffect(() => {
    const k = keep.current;
    keep.current = null;
    if (!k) return;
    const el = document.querySelector<HTMLElement>(`.prose-read [data-block="${CSS.escape(k.id)}"]`);
    if (el) window.scrollBy({ top: el.getBoundingClientRect().top - k.top, behavior: "instant" });
  }, [article]);

  if (missing)
    return (
      <main className="grid min-h-dvh place-items-center px-6 text-center">
        <div>
          <BossWordmark />
          <p className="mt-6 font-serif text-[26px] text-ink">This text is not on this device.</p>
          <p className="mt-2 text-[14px] text-ink-3">Sign in on this device to sync your library. Very large books may not sync and stay on the device that opened them.</p>
          <Link href="/library" className="mt-6 inline-flex h-10 items-center rounded-full bg-ink px-5 text-[14px] font-medium text-bg">
            Back to the library
          </Link>
        </div>
      </main>
    );
  if (!shown)
    return (
      <main aria-busy className="mx-auto max-w-[44rem] px-6 pt-[calc(var(--topbar-h)+64px)]" style={{ animation: "fade 0.4s 0.15s var(--ease-out) both" }}>
        <div className="shimmer h-12 w-[78%] rounded-[10px]" />
        <div className="shimmer mt-4 h-12 w-[46%] rounded-[10px]" />
        <div className="shimmer mt-8 h-4 w-[60%]" />
        <div className="mt-14 space-y-3">
          {[96, 92, 98, 88, 94, 60].map((w, i) => (
            <div key={i} className="shimmer h-4" style={{ width: `${w}%`, animationDelay: `${i * 0.06}s` }} />
          ))}
        </div>
      </main>
    );
  return <ReaderInner article={shown} />;
}

const GUTTER_WIDE = 64;
/** Paragraphs in the very first draw of a long text: about two screens. */
const FIRST_BEFORE = 6;
const FIRST_AFTER = 16;

function ReaderInner({ article }: { article: Article }) {
  const ix = useMemo(() => {
    const kept = useStore.getState().library.find((x) => x.id === article.id)?.words;
    return indexArticle(article, kept || undefined);
  }, [article]);
  const articleId = article.id;
  const [articleEl, setArticleEl] = useState<HTMLDivElement | null>(null);
  const [touchSel, setTouchSel] = useState<TouchSel>({ anchor: null, busy: false });
  const composerRef = useRef<ComposerHandle>(null);
  const [peek, setPeekState] = useState<{ n: number; rect: DOMRect } | null>(null);
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [openHl, setOpenHl] = useState<OpenHighlight | null>(null);
  const [toast, setToast] = useState<null | { kind: "hint" }>(null);
  const [resume, setResume] = useState<Resume | null>(null);
  const resumeRef = useRef(resume);
  resumeRef.current = resume;
  const [focusHint, setFocusHint] = useState(false);

  const glosses = useGlosses(articleId);
  const highlights = useHighlights(articleId);
  const pending = useStore((s) => s.pending);
  const focusMode = useStore((s) => s.focusMode);
  const notebookOpen = useStore((s) => s.notebookOpen);
  const showNumbers = useStore((s) => s.settings.numbers);
  const showRail = useStore((s) => s.settings.rail);
  const size = useStore((s) => s.settings.size);
  const hydrated = useStore((s) => s.hydrated);
  const notesIn = useStore((s) => s.notesReady);
  const setUI = useStore((s) => s.setUI);
  const setProgress = useStore((s) => s.setProgress);

  const wide = useMedia("(min-width: 1280px)", false);
  const withRail = useMedia("(min-width: 1080px)", false);

  const totalBlocks = ix.article.blocks.length;
  const virtual = totalBlocks > VIRTUAL_THRESHOLD;
  // Where they left off, when the book opens there (the same test as the "pick up" effect below).
  const [openAt] = useState<string | null>(() => {
    if (!virtual || new URLSearchParams(window.location.search).has("hl")) return null;
    const p = useStore.getState().progress[articleId];
    return p && p.pct < 0.98 && (ix.numbers.get(p.block) ?? 0) > 2 ? p.block : null;
  });
  // The first draw is a small window already at that place; the rest of the window fills in right after.
  const [win, setWin] = useState<{ start: number; end: number }>(() =>
    virtual ? windowAround(openAt ? (ix.order.get(openAt) ?? 0) : 0, totalBlocks, FIRST_BEFORE, FIRST_AFTER) : { start: 0, end: totalBlocks }
  );
  const winRef = useRef(win);
  winRef.current = win;

  const currentRef = useRef<string | null>(null);
  const curIdxRef = useRef(0);
  const blocksCacheRef = useRef<HTMLElement[]>([]);
  const heightsRef = useRef<Float64Array>(new Float64Array(0));
  const offsetsRef = useRef<Float64Array>(new Float64Array(0));
  const measuredRef = useRef<Uint8Array>(new Uint8Array(0));
  const totalHeightRef = useRef(0);
  const topSpacerRef = useRef<HTMLDivElement | null>(null);
  const bottomSpacerRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<{ idx: number; vpTop: number } | null>(null);
  // Height of text left out of the spacer above (see liftFor in ./window): the one in the page now, and the one the next draw puts there.
  const liftRef = useRef(0);
  const drawnLiftRef = useRef(0);
  // Where the page was scrolled when that draw was made: the lift fix-up restores this exact place (a scrollBy after the
  // page got shorter would start from a position the browser had already clamped).
  const drawnAtRef = useRef({ y: 0, lift: 0 });
  // Run once the next window is in the page (after the lift is settled): a scroll that only means something there.
  const afterDrawRef = useRef<(() => void) | null>(null);
  const pendingJumpRef = useRef<{ id: string; flash: boolean } | null>(openAt ? { id: openAt, flash: false } : null);
  const prevIxRef = useRef<DocIndex | null>(null);
  const prevSizeRef = useRef<number>(size);

  // Ignore scroll-triggered progress saves right after mount or programmatic jumps so a stale device doesn't clobber synced progress.
  const ignoreScrollUntilRef = useRef(0);
  const lastUserScrollRef = useRef(0);
  const userScrolledRef = useRef(false);
  const saveTRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpCancelRef = useRef<(() => void) | null>(null);
  const lastRemoteAppliedRef = useRef(0);

  if (virtual && (heightsRef.current.length !== totalBlocks || prevIxRef.current !== ix || prevSizeRef.current !== size)) {
    const sizeChanged = prevIxRef.current !== null && prevSizeRef.current !== size;
    const width = typeof window !== "undefined" ? Math.min(680, Math.max(280, window.innerWidth - 48)) : 608;
    const h = estimateBlockHeights(ix.article.blocks, ix.texts, size, width);
    heightsRef.current = h;
    offsetsRef.current = new Float64Array(totalBlocks + 1);
    measuredRef.current = new Uint8Array(totalBlocks);
    totalHeightRef.current = rebuildOffsets(h, offsetsRef.current);
    if (sizeChanged && currentRef.current && !pendingJumpRef.current) {
      pendingJumpRef.current = { id: currentRef.current, flash: false };
    }
    prevIxRef.current = ix;
    prevSizeRef.current = size;
  }

  // Reset per-article UI and window state when the article changes. The same text coming back with a
  // different number of blocks (a PDF page read again, a careful re-read) is not a new article: the
  // reader keeps their place. Resetting the window to paragraph 1 there left a page scrolled deep into
  // the book with nothing mounted under it: a blank screen.
  const shownArticleRef = useRef<string | null>(null);
  useEffect(() => {
    const first = shownArticleRef.current === null;
    const sameText = shownArticleRef.current === articleId;
    shownArticleRef.current = articleId;
    if (sameText) {
      // Positions moved if blocks were added or dropped above: find the reader's paragraph by id.
      const cur = currentRef.current;
      const idx = cur ? ix.order.get(cur) : undefined;
      if (idx !== undefined) curIdxRef.current = idx;
      const isVirtual = totalBlocks > VIRTUAL_THRESHOLD;
      let next = windowForNewLength(winRef.current, curIdxRef.current, totalBlocks, isVirtual);
      if (isVirtual && cur && idx !== undefined && (idx < next.start || idx >= next.end)) {
        // Their paragraph left the window: mount around it and land on it (the layout pass does the landing).
        next = windowAround(idx, totalBlocks);
        pendingJumpRef.current = { id: cur, flash: false };
      }
      if (next.start !== winRef.current.start || next.end !== winRef.current.end) {
        anchorRef.current = null;
        winRef.current = next;
        setWin(next);
      }
      return;
    }
    setUI({ activeGloss: null, hoverGloss: null, activeHighlight: null, pending: null, cursor: null, notebookOpen: false });
    useReaderPos.getState().set({ current: null, pastTitle: false });
    if (first) {
      curIdxRef.current = openAt ? (ix.order.get(openAt) ?? 0) : 0;
      return;
    }
    const nextEnd = totalBlocks > VIRTUAL_THRESHOLD ? Math.min(totalBlocks, OVERSCAN_BEFORE + OVERSCAN_AFTER) : totalBlocks;
    if (winRef.current.start !== 0 || winRef.current.end !== nextEnd) {
      winRef.current = { start: 0, end: nextEnd };
      setWin({ start: 0, end: nextEnd });
    }
    curIdxRef.current = 0;
    currentRef.current = null;
    anchorRef.current = null;
    pendingJumpRef.current = null;
  }, [articleId, setUI, totalBlocks, ix, openAt]);

  // Dev-only probe for scripts/reader-blank-check: the window and offsets, read from outside.
  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    const w = window as unknown as { __glossReader?: unknown };
    w.__glossReader = {
      win: () => winRef.current,
      offsets: () => offsetsRef.current,
      total: totalBlocks,
      order: ix.order,
      store: useStore,
      listen: useListen,
      /** Put the window somewhere on purpose (tests of the blank-page recovery). */
      force: (start: number, end: number) => {
        winRef.current = { start, end };
        setWin({ start, end });
      },
    };
    return () => void delete w.__glossReader;
  }, [ix, totalBlocks]);

  /* ---------------- navigation ---------------- */

  const shiftWindowTo = useCallback(
    (rawStart: number, rawEnd: number, preserveAnchor: boolean) => {
      if (!virtual) return;
      const start = Math.max(0, Math.min(totalBlocks, rawStart));
      const end = Math.max(start, Math.min(totalBlocks, rawEnd));
      const curW = winRef.current;
      if (start === curW.start && end === curW.end) return;

      if (preserveAnchor && articleEl) {
        const oStart = Math.max(curW.start, start);
        const oEnd = Math.min(curW.end, end);
        let anchor: { idx: number; vpTop: number } | null = null;
        if (oStart < oEnd) {
          const pref = Math.max(oStart, Math.min(oEnd - 1, curIdxRef.current));
          const el = blocksCacheRef.current[pref - curW.start] ?? blockEl(ix.article.blocks[pref].id);
          if (el) {
            anchor = { idx: pref, vpTop: el.getBoundingClientRect().top };
          } else {
            const firstOverlap = blocksCacheRef.current[oStart - curW.start];
            if (firstOverlap) anchor = { idx: oStart, vpTop: firstOverlap.getBoundingClientRect().top };
          }
        }
        anchorRef.current = anchor;
      } else {
        anchorRef.current = null;
      }

      winRef.current = { start, end };
      setWin({ start, end });
    },
    [virtual, totalBlocks, articleEl, ix]
  );

  const ensureBlock = useCallback(
    (blockId: string, preserveAnchor = true) => {
      if (!virtual) return;
      const idx = ix.order.get(blockId);
      if (idx === undefined) return;
      const w = winRef.current;
      const atStartEdge = w.start === 0;
      const atEndEdge = w.end === totalBlocks;
      if (idx >= (atStartEdge ? 0 : w.start + 4) && idx < (atEndEdge ? totalBlocks : w.end - 4)) return;
      const { start, end } = windowAround(idx, totalBlocks);
      shiftWindowTo(start, end, preserveAnchor && Math.max(w.start, start) < Math.min(w.end, end));
    },
    [virtual, ix, totalBlocks, shiftWindowTo]
  );

  const jumpToBlock = useCallback(
    (blockId: string, opts?: { flash?: boolean }) => {
      const idx = ix.order.get(blockId);
      if (idx === undefined) return;
      const flash = opts?.flash !== false;
      const el = blockEl(blockId);
      const atStart = winRef.current.start === 0;
      const atEnd = winRef.current.end === totalBlocks;
      if (el && (!virtual || (idx >= (atStart ? 0 : winRef.current.start + 4) && idx < (atEnd ? totalBlocks : winRef.current.end - 4)))) {
        pendingJumpRef.current = null;
        const at = () => Math.max(0, el.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.28);
        const far = Math.abs(at() - window.scrollY) > window.innerHeight * 2;
        window.scrollTo({ top: at(), behavior: far ? "instant" : "smooth" });
        if (far) {
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              window.scrollTo({ top: at(), behavior: "instant" });
              syncFollowScroll();
              window.dispatchEvent(new Event("gloss:settled"));
            })
          );
        }
        if (flash) {
          el.classList.remove("is-flash");
          void el.offsetWidth;
          el.classList.add("is-flash");
          setTimeout(() => el.classList.remove("is-flash"), 1900);
        }
        return;
      }

      // Block sits outside (or at edge of) the virtual window: mount around it first, then land precisely in useLayoutEffect.
      pendingJumpRef.current = { id: blockId, flash };
      const artTopDoc = articleEl ? articleEl.getBoundingClientRect().top + window.scrollY : 0;
      const estTop = Math.max(0, artTopDoc + (offsetsRef.current[idx] ?? 0) - liftRef.current - window.innerHeight * 0.28);
      window.scrollTo({ top: estTop, behavior: "instant" });
      syncFollowScroll();
      ensureBlock(blockId, false);
    },
    [ix, virtual, totalBlocks, articleEl, ensureBlock]
  );

  // Back to the top of the text. Deep in a long book a smooth scroll is cut short by the first window
  // shift (its anchor correction scrolls the page), so there: mount the start, then jump.
  const toTop = useCallback(() => {
    if (virtual && winRef.current.start > 0) {
      pendingJumpRef.current = null;
      const w = windowAround(0, totalBlocks);
      // The top of the page means the start of the text only once the lift is back to 0: scroll after that draw.
      afterDrawRef.current = () => window.scrollTo({ top: 0, behavior: "instant" });
      shiftWindowTo(w.start, w.end, false);
    } else {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [virtual, totalBlocks, shiftWindowTo]);

  const api = useMemo<ReaderApi>(
    () => ({
      ix,
      jumpToBlock,
      ensureBlock,
      toTop,
      jumpTo: (n, opts) => {
        const id = ix.byNumber.get(n);
        if (id) jumpToBlock(id, opts);
      },
      peek: (n, rect) => {
        if (peekTimer.current) clearTimeout(peekTimer.current);
        if (n === null || !rect) {
          setPeekState(null);
          return;
        }
        peekTimer.current = setTimeout(() => setPeekState({ n, rect }), 220);
      },
    }),
    [ix, jumpToBlock, ensureBlock, toTop]
  );

  /* ---------------- marks per block ---------------- */

  const marksByBlock = useMemo(() => {
    const map = new Map<string, Mark[]>();
    const add = (blockId: string, m: Mark) => {
      const list = map.get(blockId) ?? [];
      list.push(m);
      map.set(blockId, list);
    };
    const place = (a: Anchor, kind: Mark["kind"], id: string, color?: string, note?: boolean) => {
      const si = ix.order.get(a.start.b) ?? 0;
      const ei = ix.order.get(a.end.b) ?? si;
      for (let i = si; i <= ei; i++) {
        const b = article.blocks[i];
        const span = spanIn(a, b.id, ix.texts.get(b.id)?.length ?? 0, ix.order);
        if (span) add(b.id, { from: span[0], to: span[1], kind, id, color, ...(note && b.id === a.end.b ? { note } : {}) });
      }
    };
    for (const h of highlights) place(h.anchor, "hl", h.id, h.color, Boolean(h.note));
    for (const g of glosses) if (g.anchor) place(g.anchor, "gloss", g.id);
    if (pending) place(pending, "pending", "pending");
    return map;
  }, [glosses, highlights, pending, ix, article.blocks]);

  const notes = useMemo(() => highlights.filter((h) => h.note), [highlights]);
  const openNote = useCallback((h: { id: string; anchor: Anchor }) => setOpenHl({ id: h.id, anchor: h.anchor, at: Date.now(), note: true }), []);
  const atBlocks = useMemo(() => new Set(glosses.filter((g) => !g.anchor && g.at).map((g) => g.at!)), [glosses]);
  // The drop cap goes on the first real paragraph, not a one-line caption or credit.
  const firstPara = useMemo(() => article.blocks.find((b) => b.type === "p" && (ix.texts.get(b.id)?.length ?? 0) >= 180)?.id, [article.blocks, ix]);

  const onAskBlock = useCallback(
    (blockId: string) => {
      setUI({ cursor: blockId });
      selectBlock(blockId);
    },
    [setUI]
  );

  /* ---------------- reading position ---------------- */

  useEffect(() => {
    lastRemoteAppliedRef.current = 0;
    pullNow();
    return () => {
      jumpCancelRef.current?.();
      jumpCancelRef.current = null;
      if (saveTRef.current) {
        clearTimeout(saveTRef.current);
        saveTRef.current = null;
      }
    };
  }, [articleId]);

  const scrollToBlockStable = useCallback(
    (blockId: string) => {
      jumpCancelRef.current?.();
      jumpCancelRef.current = null;
      if (saveTRef.current) {
        clearTimeout(saveTRef.current);
        saveTRef.current = null;
      }
      userScrolledRef.current = false;
      ignoreScrollUntilRef.current = Date.now() + 1800;
      const idx = ix.order.get(blockId);
      if (idx === undefined) return;

      const w0 = winRef.current;
      // Outside the window: the layout pass lands on it once it is mounted (no frame over the spacer in between).
      if (virtual && (idx < w0.start || idx >= w0.end)) pendingJumpRef.current = { id: blockId, flash: false };
      ensureBlock(blockId);

      let cancelled = false;
      let raf1 = 0;
      let raf2 = 0;
      let t1: ReturnType<typeof setTimeout> | null = null;
      let t2: ReturnType<typeof setTimeout> | null = null;

      const scrollOnce = (settled = false) => {
        if (cancelled || userScrolledRef.current) return;
        const targetEl = blockEl(blockId);
        if (!targetEl) {
          const artTopDoc = articleEl ? articleEl.getBoundingClientRect().top + window.scrollY : 0;
          const est = Math.max(0, artTopDoc + (offsetsRef.current[idx] ?? 0) - liftRef.current - window.innerHeight * 0.28);
          window.scrollTo({ top: est, behavior: "instant" });
          syncFollowScroll();
          return;
        }
        const to = Math.max(0, targetEl.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.28);
        window.scrollTo({ top: to, behavior: "instant" });
        syncFollowScroll();
        if (settled) window.dispatchEvent(new Event("gloss:settled"));
      };

      scrollOnce();
      raf1 = requestAnimationFrame(() => {
        scrollOnce();
        raf2 = requestAnimationFrame(() => scrollOnce(true));
      });
      t1 = setTimeout(() => scrollOnce(), 100);
      t2 = setTimeout(() => scrollOnce(true), 280);

      jumpCancelRef.current = () => {
        cancelled = true;
        if (raf1) cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
        if (t1) clearTimeout(t1);
        if (t2) clearTimeout(t2);
      };
    },
    [ix, articleEl, ensureBlock, virtual]
  );

  // Measure newly mounted block pitch heights and compensate overlap anchor scroll before browser paint.
  useLayoutEffect(() => {
    if (!articleEl || !virtual) {
      liftRef.current = 0;
      page.lift = page.below = 0;
      return;
    }

    const nodes = Array.from(articleEl.querySelectorAll<HTMLElement>("[data-block]"));
    blocksCacheRef.current = nodes;
    const w = winRef.current;

    // The lift changed with this window: everything in the page moved by the difference. Scroll with it, so the
    // same text stays under the reader and page position keeps meaning the same place in the text.
    if (drawnLiftRef.current !== liftRef.current) {
      const at = drawnAtRef.current;
      liftRef.current = drawnLiftRef.current;
      window.scrollTo({ top: Math.max(0, at.y + at.lift - liftRef.current), behavior: "instant" });
      syncFollowScroll();
    }
    page.lift = liftRef.current;
    page.below = Math.max(0, totalHeightRef.current - (offsetsRef.current[w.end] ?? totalHeightRef.current) - BOTTOM_MAX);

    const anc = anchorRef.current;
    anchorRef.current = null;
    if (anc && anc.idx >= w.start && anc.idx < w.end) {
      const aEl = nodes[anc.idx - w.start];
      if (aEl) {
        const delta = aEl.getBoundingClientRect().top - anc.vpTop;
        if (Math.abs(delta) > 0.5) {
          window.scrollBy(0, delta);
          syncFollowScroll();
        }
      }
    }

    const h = heightsRef.current;
    const m = measuredRef.current;
    let changed = false;
    for (let k = 0; k < nodes.length; k++) {
      const gi = w.start + k;
      if (gi >= totalBlocks) break;
      let step: number;
      if (k + 1 < nodes.length) {
        step = nodes[k + 1].offsetTop - nodes[k].offsetTop;
      } else {
        const extra = gi === totalBlocks - 1 ? 0 : Math.round((size || 19) * 1.05);
        step = nodes[k].offsetHeight + extra;
      }
      if (step > 4 && (!m[gi] || Math.abs(h[gi] - step) > 0.5)) {
        h[gi] = step;
        m[gi] = 1;
        changed = true;
      }
    }
    if (changed) {
      totalHeightRef.current = rebuildOffsets(h, offsetsRef.current);
      if (bottomSpacerRef.current) {
        const bH = Math.max(0, totalHeightRef.current - (offsetsRef.current[w.end] ?? totalHeightRef.current));
        bottomSpacerRef.current.style.height = `${Math.min(BOTTOM_MAX, bH)}px`;
        page.below = Math.max(0, bH - BOTTOM_MAX);
      }
    }

    const pj = pendingJumpRef.current;
    if (pj) {
      const el = blockEl(pj.id);
      if (el) {
        pendingJumpRef.current = null;
        const top = Math.max(0, el.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.28);
        window.scrollTo({ top, behavior: "instant" });
        syncFollowScroll();
        if (pj.flash) {
          el.classList.remove("is-flash");
          void el.offsetWidth;
          el.classList.add("is-flash");
          setTimeout(() => el.classList.remove("is-flash"), 1900);
        }
        window.dispatchEvent(new Event("gloss:settled"));
      }
    }

    const after = afterDrawRef.current;
    afterDrawRef.current = null;
    after?.();

    window.dispatchEvent(new Event("gloss:window"));
  }, [articleEl, virtual, win.start, win.end, ix, size, totalBlocks]);

  // Whole-text answers sit beside the first paragraph that starts on screen, starting search near current scroll index.
  const askAnchor = useCallback(() => {
    const all = blocksCacheRef.current;
    if (all.length) {
      const base = virtual ? winRef.current.start : 0;
      const start = Math.max(0, curIdxRef.current - base - 4);
      const limit = window.innerHeight * 0.7;
      for (let i = start; i < all.length; i++) {
        const el = all[i];
        const tp = el.dataset.type;
        if (tp === "h2" || tp === "h3") continue;
        const top = el.getBoundingClientRect().top;
        if (top >= limit) break;
        if (top >= 72) return el.dataset.block ?? null;
      }
    }
    return currentRef.current;
  }, [virtual]);

  useEffect(() => {
    if (!articleEl) return;
    let raf = 0;
    let pendingSave = false;
    let lastPast: boolean | null = null;
    let prevReadIdx = -1;
    userScrolledRef.current = false;
    ignoreScrollUntilRef.current = Date.now() + 1800;

    const rebuildCache = () => {
      blocksCacheRef.current = Array.from(articleEl.querySelectorAll<HTMLElement>("[data-block]"));
    };
    rebuildCache();

    const firstIdx = (all: HTMLElement[]) => (all[0]?.isConnected && all[0].dataset.block ? (ix.order.get(all[0].dataset.block) ?? -1) : -1);
    const measure = (allowSave: boolean) => {
      raf = 0;
      let all = blocksCacheRef.current;
      const w = winRef.current;
      const base = virtual ? w.start : 0;
      // The list of paragraphs in the page can be stale (detached after a redraw): read it again before giving up.
      if (!all.length || (virtual && firstIdx(all) !== w.start) || !all[0].isConnected) {
        rebuildCache();
        all = blocksCacheRef.current;
      }
      if (!all.length) return;
      // Still not the window asked for: React has not drawn it yet, and its layout pass measures again.
      if (virtual && firstIdx(all) !== w.start) return;
      const line = window.innerHeight * 0.32;
      const artTop = articleEl.getBoundingClientRect().top;

      let lo = Math.max(0, Math.min(totalBlocks - 1, curIdxRef.current));
      if (virtual && line < all[0].getBoundingClientRect().top && w.start > 0) {
        const abovePx = all[0].getBoundingClientRect().top - line;
        const targetY = Math.max(0, (offsetsRef.current[w.start] ?? 0) - abovePx);
        lo = Math.min(w.start - 1, indexAtY(offsetsRef.current, totalBlocks, targetY));
      } else if (virtual && line > all[all.length - 1].getBoundingClientRect().bottom && w.end < totalBlocks) {
        const belowPx = line - all[all.length - 1].getBoundingClientRect().bottom;
        const targetY = (offsetsRef.current[w.end] ?? 0) + belowPx;
        lo = Math.max(w.end, Math.min(totalBlocks - 1, indexAtY(offsetsRef.current, totalBlocks, targetY)));
      } else {
        // Fast local walk from the last index; fall back to binary search over getBoundingClientRect on big jumps.
        let llo = Math.max(0, Math.min(all.length - 1, curIdxRef.current - base));
        let steps = 0;
        while (llo + 1 < all.length && steps < 16 && all[llo + 1].getBoundingClientRect().top <= line) {
          llo++;
          steps++;
        }
        while (llo > 0 && steps < 16 && all[llo].getBoundingClientRect().top > line) {
          llo--;
          steps++;
        }
        if ((llo + 1 < all.length && all[llo + 1].getBoundingClientRect().top <= line) || (llo > 0 && all[llo].getBoundingClientRect().top > line)) {
          let l = 0;
          let hi = all.length - 1;
          while (l < hi) {
            const mid = (l + hi + 1) >> 1;
            if (all[mid].getBoundingClientRect().top <= line) l = mid;
            else hi = mid - 1;
          }
          llo = l;
        }
        lo = base + llo;
      }
      curIdxRef.current = lo;

      if (virtual) {
        const nearTop = w.start > 0 && lo < w.start + SHIFT_MARGIN;
        const nearBottom = w.end < totalBlocks && lo > w.end - SHIFT_MARGIN;
        const outside = lo < w.start || lo >= w.end;
        if (nearTop || nearBottom || outside) {
          const { start: targetStart, end: targetEnd } = windowAround(lo, totalBlocks);
          shiftWindowTo(targetStart, targetEnd, !outside);
        }
      }

      if (focusMode) {
        const llo = lo - base;
        if (llo >= 0 && llo < all.length) {
          const readLine = window.innerHeight * 0.2;
          let rIdx = llo;
          while (rIdx >= 0 && all[rIdx].getBoundingClientRect().bottom >= readLine) rIdx--;
          while (rIdx + 1 < all.length && all[rIdx + 1].getBoundingClientRect().bottom < readLine) rIdx++;
          if (rIdx > prevReadIdx) {
            for (let i = Math.max(0, prevReadIdx + 1); i <= rIdx; i++) all[i].dataset.read = "";
          } else if (rIdx < prevReadIdx) {
            for (let i = Math.max(0, rIdx + 1); i <= prevReadIdx; i++) delete all[i].dataset.read;
          }
          prevReadIdx = rIdx;
        } else if (virtual && lo < w.start) {
          for (let i = 0; i <= prevReadIdx && i < all.length; i++) delete all[i].dataset.read;
          prevReadIdx = -1;
        } else if (virtual && lo >= w.end) {
          for (let i = Math.max(0, prevReadIdx + 1); i < all.length; i++) all[i].dataset.read = "";
          prevReadIdx = all.length - 1;
        }
      }

      const id = ix.article.blocks[lo]?.id ?? null;
      const nextPast = artTop < 120;
      if (id !== currentRef.current || nextPast !== lastPast) {
        currentRef.current = id;
        lastPast = nextPast;
        useReaderPos.getState().set({ current: id, pastTitle: nextPast });
        if (useStore.getState().focusMode && id) setUI({ cursor: id });
      }
      if (allowSave && userScrolledRef.current && Date.now() >= ignoreScrollUntilRef.current) {
        if (saveTRef.current) clearTimeout(saveTRef.current);
        saveTRef.current = setTimeout(() => {
          saveTRef.current = null;
          if (!userScrolledRef.current || Date.now() < ignoreScrollUntilRef.current) return;
          const id2 = currentRef.current;
          if (!id2) return;
          const atEnd = (!virtual || winRef.current.end === totalBlocks) && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 40;
          // A book still loading its rest is never "finished" at the end of what is loaded.
          const loading = ix.article.importState;
          const pct = window.scrollY + liftRef.current < 160 ? 0 : partialPct(atEnd ? 1 : ((ix.order.get(id2) ?? 0) + 1) / totalBlocks, loading);
          // While listening, the voice owns the saved place (it keeps the sentence too).
          if (useListen.getState().status !== "idle") return;
          const was = useStore.getState().progress[articleId];
          // Don't re-stamp `at` when still on the same paragraph.
          if (was && was.block === id2) return;
          setProgress(articleId, { block: id2, pct, at: Date.now() });
        }, 800);
      }
    };
    const on = (allowSave: boolean) => {
      pendingSave = pendingSave || allowSave;
      if (!raf) {
        raf = requestAnimationFrame(() => {
          const save = pendingSave;
          pendingSave = false;
          measure(save);
        });
      }
    };
    const markUser = () => {
      userScrolledRef.current = true;
      lastUserScrollRef.current = Date.now();
      jumpCancelRef.current?.();
      jumpCancelRef.current = null;
    };
    const onPointerDown = (e: PointerEvent) => {
      if ((e.target as HTMLElement | null)?.closest("[data-resume]")) return;
      markUser();
    };
    const NAV_KEYS = new Set(["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " ", "j", "k"]);
    const onNavKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable]")) return;
      if (NAV_KEYS.has(e.key)) markUser();
    };
    const onScroll = () => {
      if (userScrolledRef.current && Date.now() >= ignoreScrollUntilRef.current) {
        lastUserScrollRef.current = Date.now();
        on(true);
      } else {
        on(false);
      }
    };
    const onNonUser = () => on(false);
    const onWindow = () => {
      prevReadIdx = -1;
      on(false);
    };
    measure(false);
    window.addEventListener("wheel", markUser, { passive: true });
    window.addEventListener("touchmove", markUser, { passive: true });
    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("keydown", onNavKey);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onNonUser);
    window.addEventListener("gloss:settled", onNonUser);
    window.addEventListener("gloss:window", onWindow);
    return () => {
      window.removeEventListener("wheel", markUser);
      window.removeEventListener("touchmove", markUser);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onNavKey);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onNonUser);
      window.removeEventListener("gloss:settled", onNonUser);
      window.removeEventListener("gloss:window", onWindow);
      if (raf) cancelAnimationFrame(raf);
      if (saveTRef.current) {
        clearTimeout(saveTRef.current);
        saveTRef.current = null;
      }
      if (prevReadIdx >= 0) {
        for (let i = 0; i <= prevReadIdx && i < blocksCacheRef.current.length; i++) delete blocksCacheRef.current[i].dataset.read;
      }
    };
  }, [articleEl, articleId, setProgress, setUI, ix, totalBlocks, focusMode, size, virtual, shiftWindowTo]);

  /* ---------------- never a blank page ---------------- */

  // Many things move the window (scrolling, jumps, the voice, a new reading of the text). If the screen
  // ever sits over the spacer with no paragraph under it, put the paragraphs back where the screen is.
  // This runs on timers, not animation frames (those stop behind a locked screen), and does not depend on
  // measure() above. If two tries don't bring the text back, say so and offer a way out.
  const [stuck, setStuck] = useState(false);
  const healTriesRef = useRef(0);
  const indexOnScreen = useCallback(() => {
    if (!articleEl) return curIdxRef.current;
    const artTopDoc = articleEl.getBoundingClientRect().top + window.scrollY;
    return indexAtY(offsetsRef.current, totalBlocks, window.scrollY + window.innerHeight * 0.32 - artTopDoc + liftRef.current);
  }, [articleEl, totalBlocks]);
  useEffect(() => {
    healTriesRef.current = 0;
    setStuck(false);
    if (!articleEl || !virtual) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let idle: ReturnType<typeof setTimeout> | null = null;
    const blankNow = () => {
      if (document.visibilityState !== "visible") return false;
      let all = blocksCacheRef.current;
      if (!all.length || !all[0].isConnected || !all[all.length - 1].isConnected) {
        all = blocksCacheRef.current = Array.from(articleEl.querySelectorAll<HTMLElement>("[data-block]"));
      }
      const text = articleEl.getBoundingClientRect();
      const mounted = all.length ? { top: all[0].getBoundingClientRect().top, bottom: all[all.length - 1].getBoundingClientRect().bottom } : null;
      // The middle half of the screen: a sliver of text hidden behind the top bar or the player still reads as blank.
      return isBlank({ top: 0, bottom: window.innerHeight }, text, mounted, Math.round(window.innerHeight * 0.25));
    };
    const fine = () => {
      healTriesRef.current = 0;
      setStuck(false);
    };
    const heal = () => {
      const idx = indexOnScreen();
      const next = windowAround(idx, totalBlocks);
      const w = winRef.current;
      curIdxRef.current = idx;
      if (next.start !== w.start || next.end !== w.end) {
        pendingJumpRef.current = null;
        shiftWindowTo(next.start, next.end, false);
      } else {
        // The right paragraphs are in the page but not under the screen: land on the one that should be.
        const id = ix.article.blocks[idx]?.id;
        if (id) jumpToBlock(id, { flash: false });
      }
    };
    const check = () => {
      timer = null;
      if (!blankNow()) return fine();
      // Blank twice, a moment apart, at the same spot: not a frame caught in the middle of a redraw or a jump.
      const y = window.scrollY;
      timer = setTimeout(() => {
        timer = null;
        if (!blankNow()) return fine();
        if (Math.abs(window.scrollY - y) > 4) return schedule(250);
        if (healTriesRef.current >= 2) return setStuck(true);
        healTriesRef.current++;
        heal();
        schedule(450);
      }, 250);
    };
    const schedule = (ms: number) => {
      if (!timer) timer = setTimeout(check, ms);
    };
    const onScroll = () => {
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => schedule(0), 300);
    };
    const soon = () => schedule(120);
    const every = setInterval(() => document.visibilityState === "visible" && schedule(0), 2500);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("gloss:window", soon);
    window.addEventListener("gloss:settled", soon);
    window.addEventListener("pageshow", soon);
    window.addEventListener("focus", soon);
    document.addEventListener("visibilitychange", soon);
    schedule(600);
    return () => {
      if (timer) clearTimeout(timer);
      if (idle) clearTimeout(idle);
      clearInterval(every);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("gloss:window", soon);
      window.removeEventListener("gloss:settled", soon);
      window.removeEventListener("pageshow", soon);
      window.removeEventListener("focus", soon);
      document.removeEventListener("visibilitychange", soon);
    };
  }, [articleEl, virtual, ix, totalBlocks, indexOnScreen, shiftWindowTo, jumpToBlock]);

  const showAgain = useCallback(() => {
    healTriesRef.current = 0;
    setStuck(false);
    const id = ix.article.blocks[indexOnScreen()]?.id;
    if (id) jumpToBlock(id, { flash: false });
  }, [ix, indexOnScreen, jumpToBlock]);

  // Pick up where you left off, once, after hydration.
  const resumed = useRef(false);
  useEffect(() => {
    if (!hydrated || !articleEl || resumed.current) return;
    // A link to one highlight has to wait for the highlights.
    if (!notesIn && new URLSearchParams(window.location.search).has("hl")) return;
    resumed.current = true;
    lastRemoteAppliedRef.current = useStore.getState().remoteProgressAt[articleId] ?? 0;
    // Opened from a link to one highlight (the home page's daily one): go there, not to where you left off.
    const hlId = new URLSearchParams(window.location.search).get("hl");
    const hl = hlId ? (useStore.getState().highlights[articleId] ?? []).find((h) => h.id === hlId) : undefined;
    if (hlId) window.history.replaceState(null, "", window.location.pathname);
    if (hl) {
      requestAnimationFrame(() => {
        jumpToBlock(hl.anchor.start.b, { flash: false });
        setUI({ activeHighlight: hl.id });
      });
      return;
    }
    const p = useStore.getState().progress[articleId];
    const n = p ? ix.numbers.get(p.block) : undefined;
    if (p && n && n > 2 && p.pct < 0.98) {
      // Arriving with ?listen: the voice starts by itself, so no card.
      const auto = new URLSearchParams(window.location.search).has("listen");
      ignoreScrollUntilRef.current = Date.now() + 1800;
      requestAnimationFrame(() => {
        scrollToBlockStable(p.block);
        if (!auto) setResume({ block: p.block, off: p.off, n });
      });
    } else {
      try {
        // Wide screens already carry the hint in the empty margin.
        if (!localStorage.getItem("gloss:hinted") && !window.matchMedia("(min-width: 1280px)").matches)
          setTimeout(() => setToast((t) => t ?? { kind: "hint" }), 1400);
      } catch {}
    }
  }, [hydrated, notesIn, articleEl, articleId, ix, jumpToBlock, setUI, scrollToBlockStable]);

  // Newer reading progress arrived from another device (e.g. phone) while this book was open: jump to it.
  const remoteProgressAt = useStore((s) => s.remoteProgressAt[articleId] ?? 0);
  useEffect(() => {
    if (!hydrated || !articleEl || !remoteProgressAt || remoteProgressAt <= lastRemoteAppliedRef.current) return;
    if (useListen.getState().status !== "idle") return;
    // Only skip jumping if the reader actively scrolled here in the last 5 seconds.
    if (userScrolledRef.current && Date.now() - lastUserScrollRef.current < 5000 && !resume) return;
    lastRemoteAppliedRef.current = remoteProgressAt;
    const p = useStore.getState().progress[articleId];
    if (p && p.pct === 0) {
      ignoreScrollUntilRef.current = Date.now() + 1000;
      userScrolledRef.current = false;
      toTop();
      setResume(null);
      return;
    }
    const n = p ? ix.numbers.get(p.block) : undefined;
    if (!p || !n || n <= 2 || p.pct >= 0.98) return;
    ignoreScrollUntilRef.current = Date.now() + 1800;
    requestAnimationFrame(() => {
      scrollToBlockStable(p.block);
      setResume({ block: p.block, off: p.off, n });
    });
  }, [hydrated, articleEl, articleId, remoteProgressAt, ix, resume, scrollToBlockStable, toTop]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.kind === "hint" ? 9000 : 6000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (!focusMode) {
      setFocusHint(false);
      return;
    }
    setFocusHint(true);
    const t = setTimeout(() => setFocusHint(false), 2900);
    return () => clearTimeout(t);
  }, [focusMode]);

  const closeResume = useCallback(() => setResume(null), []);

  const dismissHint = () => {
    try {
      localStorage.setItem("gloss:hinted", "1");
    } catch {}
    setToast(null);
  };

  // Dismiss the first-run hint toast automatically whenever the ListenBar opens so it never covers Play.
  const listenActive = useListen((s) => s.status !== "idle");
  useEffect(() => {
    if (listenActive && toast?.kind === "hint") setToast(null);
  }, [listenActive, toast]);

  /* ---------------- pointer: marks in the text ---------------- */

  const onTextClick = useCallback(
    (e: React.MouseEvent) => {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      const t = e.target as HTMLElement;
      const g = t.closest<HTMLElement>("[data-g]");
      if (g?.dataset.g) {
        const ids = g.dataset.g.split(" ");
        const active = useStore.getState().activeGloss;
        const next = ids.includes(active ?? "") && ids.length > 1 ? ids[(ids.indexOf(active!) + 1) % ids.length] : ids[ids.length - 1];
        setUI({ activeGloss: next, activeHighlight: null });
        return;
      }
      const h = t.closest<HTMLElement>("[data-h]");
      if (h?.dataset.h) {
        const id = h.dataset.h.split(" ").pop()!;
        const hl = useStore.getState().highlights[articleId]?.find((x) => x.id === id);
        if (hl) setOpenHl({ id, anchor: hl.anchor, at: Date.now() });
      }
    },
    [articleId, setUI]
  );

  const onTextOver = useCallback(
    (e: React.MouseEvent) => {
      const g = (e.target as HTMLElement).closest<HTMLElement>("[data-g]");
      const id = g?.dataset.g?.split(" ").pop() ?? null;
      if (id !== useStore.getState().hoverGloss) setUI({ hoverGloss: id });
    },
    [setUI]
  );

  const onTextLeave = useCallback(() => setUI({ hoverGloss: null }), [setUI]);

  // Clicking empty paper puts the active gloss down.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest(".gloss, [data-g], .lens, .pop, header, aside, [role=dialog], .cite, .sheet")) return;
      if (useStore.getState().activeGloss) setUI({ activeGloss: null });
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [setUI]);

  /* ---------------- keyboard ---------------- */

  useEffect(() => {
    const paraIds = article.blocks.filter((b) => ix.numbers.has(b.id)).map((b) => b.id);
    const orderedGlosses = () =>
      [...useStore.getState().glosses[articleId] ?? []].sort((a, b) => {
        const pa = ix.order.get(a.anchor?.start.b ?? a.at ?? "") ?? 0;
        const pb = ix.order.get(b.anchor?.start.b ?? b.at ?? "") ?? 0;
        return pa - pb || (a.anchor?.start.o ?? 0) - (b.anchor?.start.o ?? 0);
      });

    const moveCursor = (dir: 1 | -1) => {
      const st = useStore.getState();
      const from = st.cursor ?? currentRef.current;
      let i = from ? paraIds.indexOf(from) : -1;
      if (i < 0) i = dir === 1 ? -1 : paraIds.length;
      const next = paraIds[Math.max(0, Math.min(paraIds.length - 1, i + dir))];
      ensureBlock(next);
      setUI({ cursor: next });
      const el = blockEl(next);
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.top < 90 || r.bottom > window.innerHeight - 110) jumpToBlock(next, { flash: false });
      } else {
        jumpToBlock(next, { flash: false });
      }
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
          e.preventDefault();
          composerRef.current?.focus();
        }
        return;
      }
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]")) return;
      const sel = window.getSelection();
      const hasSel = sel && !sel.isCollapsed;
      const st = useStore.getState();
      switch (e.key) {
        case "j":
          e.preventDefault();
          moveCursor(1);
          break;
        case "k":
          e.preventDefault();
          moveCursor(-1);
          break;
        case "Enter":
          if (!hasSel && st.cursor) {
            e.preventDefault();
            selectBlock(st.cursor);
          }
          break;
        case "/":
          e.preventDefault();
          composerRef.current?.focus();
          break;
        // Long books: the page holds only part of the text, so the browser's own Home and End stop short.
        case "Home":
        case "End":
          if (virtual && totalBlocks > 0) {
            e.preventDefault();
            if (e.key === "Home") toTop();
            else jumpToBlock(article.blocks[totalBlocks - 1].id, { flash: false });
          }
          break;
        case "b":
        case "B": {
          const b = st.briefs[articleId];
          if (!b || b.status === "error") fetchBrief(ix);
          else setUI({ briefOpen: !st.briefOpen });
          if (window.scrollY + liftRef.current > 400) toTop();
          break;
        }
        case "n":
          setUI({ notebookOpen: !st.notebookOpen });
          break;
        case "f":
          setUI({ focusMode: !st.focusMode, cursor: st.cursor ?? currentRef.current });
          break;
        case "?":
          setUI({ shortcutsOpen: true });
          break;
        case "[":
        case "]": {
          const list = orderedGlosses();
          if (!list.length) break;
          const i = list.findIndex((g) => g.id === st.activeGloss);
          const next = e.key === "]" ? list[i < 0 ? 0 : Math.min(list.length - 1, i + 1)] : list[i < 0 ? list.length - 1 : Math.max(0, i - 1)];
          setUI({ activeGloss: next.id });
          const bid = next.anchor?.start.b ?? next.at;
          if (bid) jumpToBlock(bid, { flash: false });
          break;
        }
        case "Escape":
          if (e.defaultPrevented) break;
          if (st.shortcutsOpen) setUI({ shortcutsOpen: false });
          else if (resumeRef.current) setResume(null);
          else if (st.activeGloss) setUI({ activeGloss: null });
          else if (st.notebookOpen) setUI({ notebookOpen: false });
          else if (st.focusMode) setUI({ focusMode: false });
          else if (st.cursor) setUI({ cursor: null });
          else if (hasSel) sel?.removeAllRanges();
          // The player is open: Esc closes it before it leaves the book.
          else if (useListen.getState().status !== "idle") stopListening();
          // Local add-on: with nothing left to close, Esc leaves the book: back where you came from, else the library.
          else goBack();
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [article.blocks, articleId, ix, jumpToBlock, ensureBlock, setUI, toTop, virtual, totalBlocks]);

  useEffect(() => {
    document.title = article.title;
  }, [article.title]);

  /* ---------------- layout ---------------- */

  const gutter = GUTTER_WIDE;

  const paraCount = ix.byNumber.size;
  // A short line above the title: where this came from.
  const kicker = article.source ? article.source.split(/,|\(/)[0].trim() : article.origin === "paste" ? "Pasted text" : undefined;
  const winStart = virtual ? win.start : 0;
  const winEnd = virtual ? Math.min(totalBlocks, win.end) : totalBlocks;
  // Deep in a long book the spacers stand in for only part of the text around the window (the page must stay short enough
  // for Android to draw it): the layout pass scrolls by any change in what is left out above.
  const offStart = virtual ? (offsetsRef.current[winStart] ?? 0) : 0;
  const lift = virtual ? liftFor(liftRef.current, offStart) : 0;
  drawnLiftRef.current = lift;
  if (typeof window !== "undefined") drawnAtRef.current = { y: window.scrollY, lift: liftRef.current };
  const topH = offStart - lift;
  const bottomH = virtual ? Math.min(BOTTOM_MAX, Math.max(0, totalHeightRef.current - (offsetsRef.current[winEnd] ?? totalHeightRef.current))) : 0;

  return (
    <ReaderContext.Provider value={api}>
      <div className={`reader-root ${virtual ? "is-virtual" : ""} ${article.blocks.length > 400 ? "is-long" : ""} ${focusMode ? "focus-mode" : ""} ${showNumbers ? "" : "hide-nums"} ${notebookOpen ? "nb-open" : ""}`}>
        <TopBar listenFrom={askAnchor} />

        <main className="relative z-[1] px-4 pb-10 pt-[calc(var(--topbar-h)+64px)] sm:px-6">
          <div className="reader-grid">
            <div className="rg-rail relative min-w-0">
              <div className="sticky top-[calc(var(--topbar-h)+28px)] ml-auto h-[calc(100dvh-var(--topbar-h)-64px)] w-[28px]">{withRail && showRail && <Rail articleEl={articleEl} />}</div>
            </div>
            <div className="rg-numgap" aria-hidden />

            <div className="min-w-0">
              <header className="mb-14">
                {kicker && (
                  <p className="focus-hide rise mb-6 flex items-center gap-2 text-[13px] font-medium text-ink-3">
                    <span aria-hidden className="size-1.5 rounded-full bg-[var(--rubric)]" />
                    <span className="truncate">{kicker}</span>
                  </p>
                )}
                <h1 className={`rise font-serif font-[380] tracking-[-0.022em] text-ink text-balance ${titleClass(article.title)}`} style={{ animationDelay: "40ms" }}>
                  {article.title}
                </h1>
                {article.dek && (
                  <p className="focus-hide rise mt-5 max-w-[38rem] text-[clamp(1.05rem,1.7vw,1.19rem)] leading-[1.55] text-ink-2 text-pretty" style={{ animationDelay: "90ms" }}>
                    {article.dek}
                  </p>
                )}

                {/* Byline: who and when on one line, how long underneath, the original on the right. */}
                <div className="focus-hide rise mt-8 flex items-center gap-4 border-t border-rule pt-5" style={{ animationDelay: "140ms" }}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14.5px] leading-snug text-ink">
                      {article.author ? <span className="font-medium">{article.author}</span> : <span className="font-medium">{kicker ?? "Untitled source"}</span>}
                      {article.published && <span className="text-ink-3">{`  \u00b7  ${article.published}`}</span>}
                    </p>
                    <p className="mt-1 text-[13px] leading-snug text-ink-3">
                      {readingMinutes(ix.words)} min read <span className="text-ink-4">{"\u00b7"}</span> {paraCount} paragraphs
                    </p>
                  </div>
                  {article.sourceUrl && (
                    <a
                      href={article.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-rule px-3.5 text-[13px] font-medium text-ink-2 transition-[border-color,color,transform] hover:border-rule-strong hover:text-ink active:scale-[0.97]"
                    >
                      Original <ArrowUpRight size={14} strokeWidth={2} />
                    </a>
                  )}
                </div>
                <Reformat article={article} />
                <div className="focus-hide rise" style={{ animationDelay: "200ms" }}>
                  <Brief />
                </div>
              </header>

              <ProseBlocks
                ix={ix}
                virtual={virtual}
                winStart={winStart}
                winEnd={winEnd}
                topH={topH}
                bottomH={bottomH}
                topSpacerRef={topSpacerRef}
                bottomSpacerRef={bottomSpacerRef}
                marksByBlock={marksByBlock}
                atBlocks={atBlocks}
                firstPara={firstPara}
                onAskBlock={onAskBlock}
                setArticleEl={setArticleEl}
                onClick={onTextClick}
                onMouseOver={onTextOver}
                onMouseLeave={onTextLeave}
              />
              <CursorTracker articleEl={articleEl} winStart={winStart} winEnd={winEnd} />
              <ImportTail article={article} className="focus-hide mt-10" />

              <footer className="focus-hide mt-16 border-t border-rule pt-10 text-[13.5px] leading-relaxed text-ink-3">
                <p aria-hidden className="mb-8 text-center font-serif text-[26px] leading-none text-[var(--rubric)]">
                  ❦
                </p>
                {article.source && <p>From {article.source}.</p>}
                <div className="mt-6 flex flex-wrap gap-2">
                  <button type="button" onClick={() => setUI({ notebookOpen: true })} className="h-9 rounded-full border border-rule px-4 text-[13px] font-medium text-ink-2 hover:border-rule-strong hover:text-ink [@media(pointer:coarse)]:min-h-11">
                    Open your notebook
                  </button>
                  <Link href="/library" className="inline-flex h-9 items-center rounded-full border border-rule px-4 text-[13px] font-medium text-ink-2 hover:border-rule-strong hover:text-ink [@media(pointer:coarse)]:min-h-11">
                    Back to the library
                  </Link>
                </div>
              </footer>

              <Composer ref={composerRef} currentBlock={askAnchor} suggestions={ARTICLE_QUESTIONS} hideSuggestions={Boolean(resume)} hideOnPhone={Boolean(resume)} />
            </div>

            <div className="rg-gutter" aria-hidden />
            <div className="rg-margin min-w-0">
              <div className="max-w-[340px]">{wide && <Margin glosses={glosses} notes={notes} articleEl={articleEl} gutter={gutter} onOpenNote={openNote} />}</div>
            </div>
          </div>
        </main>

        {focusHint && (
          <p
            role="status"
            className="focus-hint pointer-events-none fixed bottom-[calc(env(safe-area-inset-bottom)+32px)] left-[calc(50%+var(--col-x,0px))] z-[48] -translate-x-1/2 whitespace-nowrap rounded-full bg-lens px-4 py-2 text-[13px] text-lens-fg shadow-pop"
          >
            {window.matchMedia("(pointer: coarse)").matches ? "Focus mode. Scroll up for the menu." : "Focus mode. Press F or Esc to leave."}
          </p>
        )}

        {stuck && (
          <div
            role="alert"
            data-reader-stuck
            className="fixed inset-x-3 top-[calc(var(--topbar-h)+20px)] z-[49] mx-auto max-w-[420px] rounded-[20px] bg-lens p-3.5 text-lens-fg shadow-pop ring-1 ring-black/5"
            style={{ animation: "rise 0.35s var(--ease-out) both" }}
          >
            <p className="text-[14px] leading-snug">This part of the book didn’t load.</p>
            <div className="mt-2.5 flex gap-2">
              <button type="button" onClick={showAgain} className="h-10 flex-1 rounded-full bg-[var(--rubric)] text-[14px] font-medium text-rubric-fg transition-transform active:scale-[0.98]">
                Show it again
              </button>
              <button type="button" onClick={() => window.location.reload()} className="h-10 flex-1 rounded-full text-[13.5px] text-lens-fg/80 transition-colors hover:bg-lens-hover">
                Reload page
              </button>
            </div>
          </div>
        )}
        <Lens rootEl={articleEl} openHighlight={openHl} touch={touchSel} />
        <TouchSelect rootEl={articleEl} onChange={setTouchSel} />
        <ListenBar />
        {!resume && <ListenFab from={askAnchor} />}
        {resume && (
          <ResumeCard
            resume={resume}
            onClose={closeResume}
            onStartOver={() => {
              userScrolledRef.current = true;
              ignoreScrollUntilRef.current = 0;
              toTop();
              setResume(null);
              setProgress(articleId, { block: article.blocks[0]?.id ?? "b1", pct: 0, at: Date.now() });
            }}
          />
        )}
        <SignInNudge />
        {notebookOpen && <Notebook />}
        <Peek peek={peek} />
        <Shortcuts />
        {!wide && <GlossSheet />}

        {toast?.kind === "hint" && !listenActive && (
          <Toast onClose={dismissHint}>
            {window.matchMedia("(pointer: coarse)").matches ? (
              <span>Select any passage to ask about it, explain it or highlight it.</span>
            ) : (
              <span>
                Select any passage, then <span className="font-medium">just start typing</span> to ask about it.
              </span>
            )}
          </Toast>
        )}
      </div>
    </ReaderContext.Provider>
  );
}

const EMPTY: Mark[] = [];

/** Syncs `data-cursor` in O(1) directly on `[data-block]` nodes so changing the cursor never re-renders all blocks. */
function CursorTracker({ articleEl, winStart, winEnd }: { articleEl: HTMLElement | null; winStart: number; winEnd: number }) {
  const cursor = useStore((s) => s.cursor);
  const prev = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (prev.current) {
      delete prev.current.dataset.cursor;
      prev.current = null;
    }
    if (!cursor || !articleEl) return;
    const el = articleEl.querySelector<HTMLElement>(`[data-block="${CSS.escape(cursor)}"]`);
    if (el) {
      el.dataset.cursor = "";
      prev.current = el;
    }
  }, [cursor, articleEl, winStart, winEnd]);
  return null;
}

const ProseBlocks = memo(function ProseBlocks({
  ix,
  virtual,
  winStart,
  winEnd,
  topH,
  bottomH,
  topSpacerRef,
  bottomSpacerRef,
  marksByBlock,
  atBlocks,
  firstPara,
  onAskBlock,
  setArticleEl,
  onClick,
  onMouseOver,
  onMouseLeave,
}: {
  ix: DocIndex;
  virtual: boolean;
  winStart: number;
  winEnd: number;
  topH: number;
  bottomH: number;
  topSpacerRef: RefObject<HTMLDivElement | null>;
  bottomSpacerRef: RefObject<HTMLDivElement | null>;
  marksByBlock: Map<string, Mark[]>;
  atBlocks: Set<string>;
  firstPara: string | undefined;
  onAskBlock: (id: string) => void;
  setArticleEl: (el: HTMLDivElement | null) => void;
  onClick: (e: React.MouseEvent) => void;
  onMouseOver: (e: React.MouseEvent) => void;
  onMouseLeave: () => void;
}) {
  const activeGloss = useStore((s) => s.activeGloss);
  const hoverGloss = useStore((s) => s.hoverGloss);
  const activeHighlight = useStore((s) => s.activeHighlight);
  const enteringGloss = useStore((s) => s.enteringGloss);
  const enteringHighlight = useStore((s) => s.enteringHighlight);
  const showNumbers = useStore((s) => s.settings.numbers);

  const slice = virtual ? ix.article.blocks.slice(winStart, winEnd) : ix.article.blocks;

  return (
    <div
      ref={setArticleEl}
      className="prose-read"
      style={virtual ? { overflowAnchor: "none" } : undefined}
      onClick={onClick}
      onMouseOver={onMouseOver}
      onMouseLeave={onMouseLeave}
    >
      {virtual && topH > 0 && <div ref={topSpacerRef} aria-hidden style={{ height: topH, display: "flow-root", overflowAnchor: "none" }} />}
      {slice.map((b) => (
        <Block
          key={b.id}
          block={b}
          n={ix.numbers.get(b.id)}
          showNumber={showNumbers}
          first={b.id === firstPara}
          marks={marksByBlock.get(b.id) ?? EMPTY}
          activeGloss={activeGloss}
          hoverGloss={hoverGloss}
          activeHighlight={activeHighlight}
          fresh={enteringHighlight ?? enteringGloss}
          hasAt={atBlocks.has(b.id)}
          onAsk={onAskBlock}
        />
      ))}
      {virtual && bottomH > 0 && <div ref={bottomSpacerRef} aria-hidden style={{ height: bottomH, display: "flow-root", overflowAnchor: "none" }} />}
    </div>
  );
});

/** Under 1280px there is no margin, so the active gloss rises as a sheet. */
function GlossSheet() {
  const { ix } = useReader();
  const glosses = useGlosses(ix.article.id);
  const active = useStore((s) => s.activeGloss);
  const notebookOpen = useStore((s) => s.notebookOpen);
  const setUI = useStore((s) => s.setUI);
  const g = glosses.find((x) => x.id === active);
  if (!g || notebookOpen) return null;
  return (
    <div
      className="sheet scroll-thin fixed inset-x-0 bottom-0 z-[52] mx-auto max-h-[64dvh] max-w-[680px] overflow-y-auto rounded-t-[20px] border border-b-0 border-rule bg-raised pb-[max(12px,env(safe-area-inset-bottom))] shadow-pop"
      style={{ animation: "sheet-up 0.38s var(--ease-out)" }}
    >
      <div className="sticky top-0 z-10 flex items-center justify-center bg-raised/95 pb-1 pt-2.5 backdrop-blur">
        <span className="h-1 w-9 rounded-full bg-rule-strong" aria-hidden />
        <button type="button" aria-label="Close" onClick={() => setUI({ activeGloss: null })} className="absolute right-3 top-2 grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-sunk">
          <X size={16} />
        </button>
      </div>
      <div className="px-3">
        <GlossCard gloss={g} variant="sheet" active hover={false} entering={false} onActivate={() => {}} />
      </div>
    </div>
  );
}

