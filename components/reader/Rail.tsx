"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useGlosses, useHighlights, useStore } from "@/lib/store";
import { useReader } from "./context";
import { page } from "./window";

type Bar = { id: string; top: number; h: number; heading: boolean; fill: number };
type Geo = { docTop: number; docH: number; bars: Bar[]; posMap: Map<string, number> };

function resolveColor(probe: HTMLElement, expr: string, fallback: string) {
  probe.style.color = expr;
  return getComputedStyle(probe).color || fallback;
}

/**
 * A minimap of the whole text on a single DPR-scaled canvas. Paragraphs are
 * bars, your highlights are yellow, glosses are vermilion dots, and the brief's
 * sections are ticks. Viewport box moves directly in rAF with zero re-renders.
 */
export function Rail({ articleEl }: { articleEl: HTMLElement | null }) {
  const { ix, jumpToBlock } = useReader();
  const glosses = useGlosses(ix.article.id);
  const highlights = useHighlights(ix.article.id);
  const brief = useStore((s) => s.briefs[ix.article.id]);
  const size = useStore((s) => s.settings.size);
  const theme = useStore((s) => s.settings.theme);
  const pen = useStore((s) => s.settings.pen);

  const railRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<HTMLSpanElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);

  const [geo, setGeo] = useState<Geo | null>(null);
  const [railH, setRailH] = useState(0);
  const [hoverSection, setHoverSection] = useState<{ title: string; start: number; y: number } | null>(null);
  const hoverStartRef = useRef<number | null>(null);
  const drag = useRef(false);
  const lastMeasureRef = useRef<{ blocks: typeof ix.article.blocks; rh: number; docH: number; docTop: number } | null>(null);

  const measure = useCallback(() => {
    if (!articleEl || !railRef.current) return;
    const r = articleEl.getBoundingClientRect();
    const docTop = r.top + window.scrollY;
    // The whole text's height: a long book's page leaves some of it out above and below (page in ./window).
    const docH = Math.max(articleEl.offsetHeight, r.height) + page.lift + page.below;
    const rh = railRef.current.clientHeight;
    const blocks = ix.article.blocks;
    const prev = lastMeasureRef.current;
    if (prev && prev.blocks === blocks && prev.rh === rh && Math.abs(prev.docH - docH) < Math.max(80, docH * 0.005) && Math.abs(prev.docTop - docTop) < 2) {
      return;
    }
    lastMeasureRef.current = { blocks, rh, docH, docTop };

    const posMap = new Map<string, number>();
    const ests = new Float64Array(blocks.length);
    let totalEst = 0;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const len = (ix.texts.get(b.id) ?? "").length;
      const h = b.type === "h2" ? 72 : b.type === "h3" ? 56 : b.type === "figure" ? 260 : Math.max(40, Math.ceil(len / 56) * 29 + 20);
      ests[i] = h;
      totalEst += h;
    }
    const scale = totalEst > 0 ? docH / totalEst : 1;
    let acc = 0;
    const bars: Bar[] = blocks.map((b, i) => {
      const top = acc * scale;
      const h = ests[i] * scale;
      acc += ests[i];
      const len = (ix.texts.get(b.id) ?? "").length;
      posMap.set(b.id, top);
      return {
        id: b.id,
        top,
        h,
        heading: b.type === "h2" || b.type === "h3",
        fill: Math.min(1, 0.45 + len / 1400),
      };
    });

    setGeo({ docTop, docH, bars, posMap });
    setRailH(rh);
  }, [articleEl, ix.article.blocks, ix.texts]);

  useEffect(() => {
    measure();
    let raf = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastW = articleEl?.clientWidth ?? 0;
    let lastH = articleEl?.offsetHeight ?? 0;
    let lastRailH = railRef.current?.clientHeight ?? 0;
    const sched = () => {
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    };
    const onResize = () => {
      const w = articleEl?.clientWidth ?? 0;
      const h = articleEl?.offsetHeight ?? 0;
      const rh = railRef.current?.clientHeight ?? 0;
      if (w !== lastW || rh !== lastRailH) {
        lastW = w;
        lastH = h;
        lastRailH = rh;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        sched();
        return;
      }
      if (Math.abs(h - lastH) / Math.max(1, lastH) < 0.02) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        lastH = articleEl?.offsetHeight ?? lastH;
        sched();
      }, 250);
    };
    const ro = new ResizeObserver(onResize);
    if (articleEl) {
      ro.observe(articleEl);
      if (articleEl.parentElement) ro.observe(articleEl.parentElement);
    }
    if (railRef.current) ro.observe(railRef.current);
    document.fonts?.ready.then(measure).catch(() => {});
    return () => {
      ro.disconnect();
      if (timer) clearTimeout(timer);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [measure, articleEl, size]);

  // Paint minimap bars, sections, highlights, and glosses onto the single canvas.
  useEffect(() => {
    const canvas = canvasRef.current;
    const rail = railRef.current;
    const probe = probeRef.current;
    if (!canvas || !rail || !probe || !geo || geo.docH <= 0 || railH <= 0) return;

    const raf = requestAnimationFrame(() => {
      const w = rail.clientWidth;
      const h = railH;
      if (!w || !h) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const k = h / geo.docH;
      const posOf = (id: string) => {
        const top = geo.posMap.get(id);
        return top === undefined ? null : top * k;
      };

      const cInk2 = resolveColor(probe, "var(--ink-2)", "#4b463f");
      const cInk3 = resolveColor(probe, "var(--ink-3)", "#857e72");
      const cInk4 = resolveColor(probe, "var(--ink-4)", "#aba394");
      const cHl = resolveColor(probe, "var(--hl-strong)", "rgba(242, 196, 56, 0.7)");
      const cRubric = resolveColor(probe, "var(--rubric)", "#c1401b");

      // Document paragraph & heading bars
      for (const b of geo.bars) {
        const y = b.top * k;
        const bh = Math.max(1, b.h * k - 2);
        const bw = b.heading ? 18 : 18 * b.fill;
        if (b.heading) {
          ctx.globalAlpha = 0.8;
          ctx.fillStyle = cInk2;
          ctx.fillRect(6, y, bw, Math.min(4, bh));
        } else {
          ctx.globalAlpha = 0.75;
          ctx.fillStyle = cInk4;
          if (bh >= 4) {
            for (let py = y; py < y + bh; py += 3) ctx.fillRect(6, Math.round(py), bw, 1);
          } else {
            ctx.fillRect(6, y, bw, Math.max(1, Math.min(1.5, bh)));
          }
        }
      }

      // Brief section ticks
      const sections = brief?.status === "ready" ? brief.data.sections : [];
      if (sections.length) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = cInk3;
        for (const s of sections) {
          const id = ix.byNumber.get(s.start);
          const y = id ? posOf(id) : null;
          if (y !== null) ctx.fillRect(0, y, 5, 1);
        }
      }

      // Highlights
      if (highlights.length) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = cHl;
        for (const hl of highlights) {
          const y = posOf(hl.anchor.start.b);
          if (y !== null) ctx.fillRect(4, y, 22, 4);
        }
      }

      // Gloss vermilion dots
      if (glosses.length) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = cRubric;
        for (const g of glosses) {
          const id = g.anchor?.start.b ?? g.at;
          const y = id ? posOf(id) : null;
          if (y !== null) {
            ctx.beginPath();
            ctx.arc(27.5, y + 2.5, 2.5, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      ctx.globalAlpha = 1;
    });
    return () => cancelAnimationFrame(raf);
  }, [geo, railH, glosses, highlights, brief, ix, theme, pen]);

  // Move viewport indicator & ARIA value directly via ref with zero React re-renders on scroll.
  useEffect(() => {
    if (!geo || geo.docH <= 0 || railH <= 0) return;
    let raf = 0;
    const sync = () => {
      raf = 0;
      const vTopRaw = Math.max(0, (window.scrollY + page.lift - geo.docTop) * (railH / geo.docH));
      const vH = Math.max(14, Math.min(railH - vTopRaw, window.innerHeight * (railH / geo.docH)));
      const box = viewRef.current;
      if (box) {
        box.style.transform = `translateY(${vTopRaw}px)`;
        box.style.height = `${vH}px`;
      }
      const val = Math.round(Math.max(0, Math.min(1, (window.scrollY + page.lift - geo.docTop + window.innerHeight * 0.3) / geo.docH)) * 100);
      railRef.current?.setAttribute("aria-valuenow", String(val));
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(sync);
    };
    sync();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", sync);
    return () => {
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", sync);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [geo, railH]);

  if (!geo || geo.docH <= 0 || railH <= 0) {
    return (
      <div ref={railRef} className="relative h-full">
        <span ref={probeRef} aria-hidden className="pointer-events-none absolute opacity-0" />
      </div>
    );
  }

  const k = railH / geo.docH;
  const posOf = (blockId: string) => {
    const top = geo.posMap.get(blockId);
    return top === undefined ? null : top * k;
  };

  const travel = (clientY: number) => {
    const rr = railRef.current?.getBoundingClientRect();
    if (!rr) return;
    const y = Math.max(0, Math.min(railH, clientY - rr.top));
    const top = geo.docTop + y / k - page.lift - window.innerHeight * 0.3;
    // Past the part of a long book the page holds: go by paragraph instead (the reader mounts it first).
    if (top < 0 || top > document.documentElement.scrollHeight - window.innerHeight) {
      const t = y / k;
      let lo = 0;
      let hi = geo.bars.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (geo.bars[mid].top <= t) lo = mid;
        else hi = mid - 1;
      }
      const id = geo.bars[lo]?.id;
      if (id) jumpToBlock(id, { flash: false });
      return;
    }
    window.scrollTo({ top, behavior: drag.current ? "instant" : "smooth" });
  };

  const sections = brief?.status === "ready" ? brief.data.sections : [];

  return (
    <div
      ref={railRef}
      role="slider"
      aria-label="Position in the text"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={0}
      tabIndex={-1}
      className="group relative h-full cursor-pointer touch-none select-none"
      onPointerDown={(e) => {
        drag.current = false;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        travel(e.clientY);
        drag.current = true;
      }}
      onPointerMove={(e) => {
        if (drag.current && e.buttons) travel(e.clientY);
        if (!sections.length) return;
        const rr = railRef.current?.getBoundingClientRect();
        if (!rr) return;
        const hy = e.clientY - rr.top;
        let found: { title: string; start: number; y: number } | null = null;
        for (const s of sections) {
          const id = ix.byNumber.get(s.start);
          const y = id ? posOf(id) : null;
          if (y !== null && y <= hy + 2) found = { ...s, y };
        }
        if (found?.start !== hoverStartRef.current) {
          hoverStartRef.current = found?.start ?? null;
          setHoverSection(found);
        }
      }}
      onPointerUp={() => (drag.current = false)}
      onPointerLeave={() => {
        if (hoverStartRef.current !== null) {
          hoverStartRef.current = null;
          setHoverSection(null);
        }
      }}
    >
      <span ref={probeRef} aria-hidden className="pointer-events-none absolute opacity-0" />
      <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 size-full" aria-hidden />
      <span
        ref={viewRef}
        className="pointer-events-none absolute -left-[2px] top-0 w-[34px] rounded-[6px] border border-ink-3/35 bg-ink/[0.035] transition-[border-color] will-change-transform group-hover:border-ink-3/70"
        aria-hidden
      />

      {hoverSection && (
        <span
          className="pointer-events-none absolute left-[40px] z-10 whitespace-nowrap rounded-md bg-lens px-2 py-1 text-[11.5px] text-lens-fg shadow-pop"
          style={{ top: Math.max(0, hoverSection.y - 4), animation: "fade 0.15s" }}
        >
          {hoverSection.title}
          <span className="ml-2 text-[11px] tabular-nums text-lens-mute">¶{hoverSection.start}</span>
        </span>
      )}
    </div>
  );
}
