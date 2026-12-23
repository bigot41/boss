"use client";

import { memo, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { Block as BlockT, Run } from "@/lib/article";
import { useStore } from "@/lib/store";
import { NoteMarker } from "./NoteMarker";

/** `note`: a highlight with the reader's note, set only in the block where it ends. */
export type Mark = { from: number; to: number; kind: "gloss" | "hl" | "pending"; id: string; color?: string; note?: boolean };

type Props = {
  block: BlockT;
  n?: number;
  showNumber?: boolean;
  first?: boolean;
  marks: Mark[];
  activeGloss: string | null;
  hoverGloss: string | null;
  activeHighlight: string | null;
  /** A gloss or highlight created a moment ago, whose mark is drawn on. */
  fresh: string | null;
  /** A whole-text question was asked from here. */
  hasAt: boolean;
  onAsk: (blockId: string) => void;
};

function wrapRun(run: Run, text: string, key: string): ReactNode {
  // A note marker has no text; it is drawn from its label.
  if (run.fn) return <NoteMarker key={key} fn={run.fn} label={run.label ?? ""} />;
  let node: ReactNode = text;
  if (run.code) node = <code>{node}</code>;
  if (run.strong) node = <strong>{node}</strong>;
  if (run.em) node = <em>{node}</em>;
  if (run.href)
    node = (
      <a href={run.href} target="_blank" rel="noopener noreferrer">
        {node}
      </a>
    );
  return <span key={key}>{node}</span>;
}

/**
 * Splits a block's runs at every mark boundary and wraps each piece in the
 * marks that cover it. Offsets are over the block's plain text, the same
 * coordinates anchors use, so highlights never drift.
 */
function segments(block: BlockT, marks: Mark[], activeGloss: string | null, hoverGloss: string | null, activeHighlight: string | null, fresh: string | null) {
  const runs = block.runs;
  if (!marks.length) return runs.map((r, i) => wrapRun(r, r.text, String(i)));
  // Markers take no room in the text, so they sit between the pieces: each is set where its offset is reached.
  const marked: { at: number; run: Run }[] = [];
  let pos = 0;
  for (const r of runs) {
    if (r.fn) marked.push({ at: pos, run: r });
    pos += r.text.length;
  }
  let mi = 0;
  const flush = (upTo: number, out: ReactNode[]) => {
    while (mi < marked.length && marked[mi].at <= upTo) {
      out.push(wrapRun(marked[mi].run, "", `fn${mi}`));
      mi++;
    }
  };

  const bounds: number[] = [];
  let acc = 0;
  for (const r of runs) {
    bounds.push(acc);
    acc += r.text.length;
  }
  const len = acc;
  const cuts = new Set<number>([0, len, ...bounds]);
  for (const m of marks) {
    cuts.add(Math.max(0, Math.min(len, m.from)));
    cuts.add(Math.max(0, Math.min(len, m.to)));
  }
  const sorted = [...cuts].sort((a, b) => a - b);
  const out: ReactNode[] = [];
  let ri = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (b <= a) continue;
    flush(a, out);
    while (ri < runs.length - 1 && (bounds[ri + 1] <= a || runs[ri].fn)) ri++;
    const run = runs[ri];
    const text = run.text.slice(a - bounds[ri], b - bounds[ri]);
    const covering = marks.filter((m) => m.from <= a && m.to >= b);
    const key = `${a}`;
    if (!covering.length) {
      out.push(wrapRun(run, text, key));
      continue;
    }
    const g = covering.filter((m) => m.kind === "gloss").map((m) => m.id);
    const hls = covering.filter((m) => m.kind === "hl");
    const h = hls.map((m) => m.id);
    const color = hls[hls.length - 1]?.color;
    const pending = covering.some((m) => m.kind === "pending");
    const cls = [
      h.length ? "m-hl" : "",
      h.length && activeHighlight && h.includes(activeHighlight) ? "is-active" : "",
      fresh && (g.includes(fresh) || h.includes(fresh)) ? "is-new" : "",
      g.length ? "m-gloss" : "",
      g.length && activeGloss && g.includes(activeGloss) ? "is-active" : "",
      g.length && hoverGloss && g.includes(hoverGloss) ? "is-hover" : "",
      pending ? "m-pending" : "",
    ]
      .filter(Boolean)
      .join(" ");
    out.push(
      <span key={key} className={cls} data-g={g.length ? g.join(" ") : undefined} data-h={h.length ? h.join(" ") : undefined} data-c={color && color !== "yellow" ? color : undefined}>
        {wrapRun(run, text, "r")}
      </span>
    );
    // Empty and drawn by CSS, so it adds no characters and offsets stay true.
    const noted = hls.find((m) => m.note && m.to === b);
    if (noted) out.push(<span key={`${key}n`} className="note-dot" data-h={noted.id} aria-hidden />);
  }
  flush(Infinity, out);
  return out;
}

/** A picture from the source page, loaded from where it lives. One that fails to load folds away. */
/**
 * Texts imported before the srcset fix (2026-10-09) stored Substack images as
 * "https://site/p/fl_progressive:steep/https%3A%2F%2F...": the end of a CDN
 * URL that was cut at its commas. That end is the original image, URL-encoded,
 * so decoding it recovers a picture that loads. Older copies live in browsers
 * and in synced accounts, so they are repaired where they are shown.
 */
function repairSrc(src: string): string {
  const m = src.match(/\/[a-z_]+:[^/]*\/(https?%3A%2F%2F[^/?#\s]+)$/i);
  if (!m) return src;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return src;
  }
}

function Picture({
  src,
  alt,
  figureKind,
}: {
  src: string;
  alt?: string;
  figureKind?: BlockT["figureKind"];
}) {
  const [state, setState] = useState<"loading" | "ok" | "gone">("loading");
  const [zoom, setZoom] = useState(false);

  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setZoom(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [zoom]);

  if (state === "gone") return null;
  const fixed = repairSrc(src);
  return (
    <>
      <img
        src={fixed}
        alt={alt ?? ""}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        draggable={false}
        role={state === "ok" ? "button" : undefined}
        tabIndex={state === "ok" ? 0 : undefined}
        aria-label={state === "ok" ? (alt ? `Zoom ${alt}` : "Zoom figure") : undefined}
        onClick={() => state === "ok" && setZoom(true)}
        onKeyDown={(e) => {
          if (state === "ok" && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            setZoom(true);
          }
        }}
        className={`fig-img${state === "ok" ? " is-loaded cursor-zoom-in" : ""}`}
        onLoad={(e) => (e.currentTarget.naturalWidth < 48 ? setState("gone") : setState("ok"))}
        onError={() => setState("gone")}
      />
      {zoom &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fig-lightbox"
            data-figure-kind={figureKind}
            role="dialog"
            aria-modal="true"
            aria-label={alt || "Figure zoom"}
            onClick={() => setZoom(false)}
          >
            <button
              type="button"
              onClick={() => setZoom(false)}
              aria-label="Close zoom"
              className="fig-lightbox-close"
            >
              <X size={20} />
            </button>
            <div className="fig-lightbox-inner scroll-thin" onClick={(e) => e.stopPropagation()}>
              <img src={fixed} alt={alt ?? ""} className="fig-lightbox-img" />
              {alt && <p className="mt-3 text-center text-[13px] text-ink-3">{alt}</p>}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

function Table({ rows, head }: { rows: string[][]; head?: boolean }) {
  const body = head ? rows.slice(1) : rows;
  return (
    <div className="tbl scroll-thin" tabIndex={0} role="region" aria-label="Table">
      <table>
        {head && (
          <thead>
            <tr>
              {rows[0].map((c, i) => (
                <th key={i} scope="col">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {body.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BlockImpl({ block, n, showNumber, first, marks, activeGloss, hoverGloss, activeHighlight, fresh, hasAt, onAsk }: Props) {
  const Tag = block.type === "h2" ? "h2" : block.type === "h3" ? "h3" : block.type === "figure" ? "figure" : "div";
  const content = segments(block, marks, activeGloss, hoverGloss, activeHighlight, fresh);
  const listenOn = useStore((s) => s.settings.listen);
  const announceVisuals = useStore((s) => s.settings.announceVisuals);
  const showSkippedCue =
    listenOn &&
    !announceVisuals &&
    (block.type === "figure" || block.type === "table") &&
    (block.figureKind === "table" ||
      block.figureKind === "chart" ||
      block.figureKind === "diagram" ||
      block.figureKind === "scan" ||
      block.type === "table");
  return (
    <Tag
      className={`blk${first ? " is-first" : ""}`}
      data-block={block.id}
      data-type={block.type}
      data-figure-kind={block.figureKind}
      data-aside={block.aside ? "true" : undefined}
      data-n={n}
    >
      {n !== undefined && showNumber && (
        <button
          type="button"
          className="pnum"
          onClick={() => onAsk(block.id)}
          aria-label={`Ask about paragraph ${n}`}
          data-tip={`Ask about \u00b6${n}`}
          data-tip-side="left"
        >
          {hasAt && <span className="pnum-dot" aria-hidden />}
          <span className="pnum-ask" aria-hidden />
          {n}
        </button>
      )}
      {block.type === "figure" && block.src && (
        <Picture src={block.src} alt={block.alt || block.spokenSummary} figureKind={block.figureKind} />
      )}
      {block.type === "table" && block.rows ? (
        <Table rows={block.rows} head={block.head} />
      ) : block.type === "figure" ? (
        block.runs.length > 0 && <figcaption className="blk-text">{content}</figcaption>
      ) : (
        <span className="blk-text">{content}</span>
      )}
      {showSkippedCue && (
        <span className="fig-skip-cue">
          {block.figureKind === "scan"
            ? "Scanned page · skipped in audio"
            : `${block.figureKind === "table" ? "Table" : "Graphic"} · skipped in audio`}
        </span>
      )}
    </Tag>
  );
}

export const Block = memo(BlockImpl, (a, b) => {
  if (a.block !== b.block || a.n !== b.n || a.showNumber !== b.showNumber || a.first !== b.first || a.hasAt !== b.hasAt) return false;
  if (a.onAsk !== b.onAsk) return false;
  if (a.marks.length !== b.marks.length) return false;
  for (let i = 0; i < a.marks.length; i++) {
    const x = a.marks[i];
    const y = b.marks[i];
    if (x.from !== y.from || x.to !== y.to || x.id !== y.id || x.kind !== y.kind || x.color !== y.color || x.note !== y.note) return false;
  }
  if (!a.marks.length) return true;
  // Only re-render for active or hover changes that touch this block's marks.
  const ids = new Set(a.marks.map((m) => m.id));
  const touches = (p: string | null, q: string | null) => p !== q && ((p && ids.has(p)) || (q && ids.has(q)));
  return !(
    touches(a.activeGloss, b.activeGloss) ||
    touches(a.hoverGloss, b.hoverGloss) ||
    touches(a.activeHighlight, b.activeHighlight) ||
    touches(a.fresh, b.fresh)
  );
});
