"use client";

/**
 * Local add-on: hierarchical table of contents (chapters + collapsible nested sections,
 * quick filter search when long, and optional inline layout fixes + undo). "C" opens it.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, ListTree, RotateCcw } from "lucide-react";
import { blockText } from "@/lib/article";
import { isPartTitle, startsLikeLabel } from "@/lib/contents-check";
import {
  applyStructuralEdit,
  canUndoStructuralEdit,
  setBlockType,
  undoStructuralEdit,
} from "@/lib/edit-structure";
import { Popover, barBtn } from "@/components/ui/Popover";
import { useReader, useReaderPos } from "./context";
import { ImportTail } from "./ImportTail";

export function Contents() {
  const { ix, jumpToBlock } = useReader();
  const heads = useMemo(
    () =>
      mergeNumbers(
        ix.article.blocks
          .filter((b) => b.type === "h2" || b.type === "h3")
          .map((b) => ({
            id: b.id,
            order: ix.order.get(b.id) ?? 0,
            level: b.type === "h2" ? 0 : 1,
            text: blockText(b).trim(),
            page: b.page,
          }))
          .filter((h) => h.text)
      ),
    [ix]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "c" || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement).closest?.("input, textarea, [contenteditable]")) return;
      window.dispatchEvent(new Event("gloss:contents"));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (heads.length < 2) return null;
  return (
    <Popover
      label="Contents"
      tip="Chapters"
      width={340}
      triggerClass={barBtn}
      openOn="gloss:contents"
      trigger={<ListTree size={17} strokeWidth={1.8} />}
    >
      {(close) => (
        <ContentsList
          heads={heads}
          onJump={(id) => {
            jumpToBlock(id, { flash: false });
            close();
          }}
        />
      )}
    </Popover>
  );
}

type Head = { id: string; order: number; level: number; text: string; page?: number };

const NUMBER_ONLY = /^(?:(?:chapter|book|part|CHAPTER|BOOK|PART|Chapter|Book|Part)\s+)?(?:[IVXLCDM]+|\d+)[.:]?$/;
function mergeNumbers(heads: Head[]): Head[] {
  const out: Head[] = [];
  for (let i = 0; i < heads.length; i++) {
    const h = heads[i];
    const next = heads[i + 1];
    if (next && NUMBER_ONLY.test(h.text) && !NUMBER_ONLY.test(next.text) && !startsLikeLabel(next.text) && next.order - h.order <= 2) {
      // The pair is a chapter if either half is: the number and its title are not always marked alike.
      out.push({ ...h, level: Math.min(h.level, next.level), text: `${h.text} · ${next.text}` });
      i++;
    } else out.push(h);
  }
  return out;
}

type ChapterGroup = {
  parent: Head;
  sections: Head[];
};

function groupHierarchy(heads: Head[]): { chapters: ChapterGroup[]; hasHierarchy: boolean } {
  const hasH2 = heads.some((h) => h.level === 0);
  const hasH3 = heads.some((h) => h.level === 1);
  if (!hasH2 || !hasH3) {
    return {
      chapters: heads.map((h) => ({ parent: h, sections: [] })),
      hasHierarchy: false,
    };
  }
  const chapters: ChapterGroup[] = [];
  for (const h of heads) {
    if (h.level === 0 || chapters.length === 0) {
      chapters.push({ parent: h, sections: [] });
    } else {
      chapters[chapters.length - 1].sections.push(h);
    }
  }
  return { chapters, hasHierarchy: true };
}

function ContentsList({
  heads,
  onJump,
}: {
  heads: Head[];
  onJump: (id: string) => void;
}) {
  const { ix } = useReader();
  const current = useReaderPos((s) => s.current);
  const curOrder = current ? ix.order.get(current) ?? 0 : 0;

  let here: string | null = null;
  let lo = 0;
  let hi = heads.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (heads[mid].order <= curOrder) {
      here = heads[mid].id;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const { chapters, hasHierarchy } = useMemo(() => groupHierarchy(heads), [heads]);
  // "Part One" rows head the chapters after them, unless the whole list is parts.
  const hasParts = useMemo(() => {
    const n = chapters.filter((g) => g.parent.level === 0 && isPartTitle(g.parent.text)).length;
    return n > 0 && n < chapters.length / 2;
  }, [chapters]);
  const hereChapterId = useMemo(() => {
    if (!here) return chapters[0]?.parent.id ?? null;
    for (const g of chapters) {
      if (g.parent.id === here || g.sections.some((s) => s.id === here)) return g.parent.id;
    }
    return null;
  }, [chapters, here]);

  const collapsible = hasHierarchy && heads.length > 26;
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() =>
    hereChapterId ? { [hereChapterId]: true } : {}
  );
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(false);

  const q = query.trim().toLowerCase();
  const filteredChapters = useMemo(() => {
    if (!q) return chapters;
    return chapters
      .map((g) => {
        const pMatch = g.parent.text.toLowerCase().includes(q);
        const matchedSections = g.sections.filter((s) => s.text.toLowerCase().includes(q));
        if (pMatch) return g;
        if (matchedSections.length) return { parent: g.parent, sections: matchedSections };
        return null;
      })
      .filter((x): x is ChapterGroup => Boolean(x));
  }, [chapters, q]);

  const listRef = useRef<HTMLOListElement>(null);
  const hereRef = useRef(here);
  useLayoutEffect(() => {
    const ol = listRef.current;
    const at = hereRef.current;
    const li = at ? ol?.querySelector<HTMLElement>(`[data-head="${CSS.escape(at)}"]`) : null;
    if (!ol || !li) return;
    const target = () =>
      Math.max(0, Math.min(ol.scrollHeight - ol.clientHeight, li.offsetTop - (ol.clientHeight - li.offsetHeight) / 2));
    const to = target();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || to < ol.clientHeight / 2) {
      ol.scrollTop = to;
      return;
    }
    const from = Math.max(0, to - ol.clientHeight * 0.9);
    ol.scrollTop = from;
    let raf = 0;
    const t0 = performance.now();
    const stop = () => cancelAnimationFrame(raf);
    const step = (now: number) => {
      const k = Math.min(1, Math.max(0, now - t0) / 420);
      ol.scrollTop = from + (target() - from) * (1 - Math.pow(1 - k, 3));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    ol.addEventListener("pointerdown", stop, { once: true });
    ol.addEventListener("wheel", stop, { once: true, passive: true });
    return () => {
      stop();
      ol.removeEventListener("pointerdown", stop);
      ol.removeEventListener("wheel", stop);
    };
  }, []);

  const canEdit = ix.article.origin !== "sample";
  const loading = Boolean(ix.article.importState);
  const hasUndo = canEdit && canUndoStructuralEdit(ix.article.id);

  const renderEditActions = (h: Head) => {
    if (!editing) return null;
    return (
      <span className="ml-1 flex shrink-0 items-center gap-0.5 pr-1">
        {h.level === 1 ? (
          <button
            type="button"
            title="Promote to chapter (H2)"
            onClick={() => void applyStructuralEdit(ix.article.id, (a) => setBlockType(a, h.id, "h2"))}
            className="rounded px-1.5 py-0.5 text-[10.5px] font-medium text-ink-3 hover:bg-raised hover:text-ink"
          >
            H2
          </button>
        ) : (
          <button
            type="button"
            title="Demote to section (H3)"
            onClick={() => void applyStructuralEdit(ix.article.id, (a) => setBlockType(a, h.id, "h3"))}
            className="rounded px-1.5 py-0.5 text-[10.5px] font-medium text-ink-3 hover:bg-raised hover:text-ink"
          >
            H3
          </button>
        )}
        <button
          type="button"
          title="Turn into normal paragraph"
          onClick={() => void applyStructuralEdit(ix.article.id, (a) => setBlockType(a, h.id, "p"))}
          className="rounded px-1.5 py-0.5 text-[10.5px] font-medium text-rubric-text hover:bg-raised"
        >
          ×
        </button>
      </span>
    );
  };

  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-[13.5px] font-medium text-ink">
          Contents
          <span className="ml-1.5 text-[12px] font-normal text-ink-4">{heads.length}</span>
        </p>
        {canEdit && (
          <span className="flex items-center gap-1.5">
            {hasUndo && (
              <button
                type="button"
                onClick={() => void undoStructuralEdit(ix.article.id)}
                aria-label="Undo layout edit"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] text-ink-3 hover:bg-sunk hover:text-ink"
              >
                <RotateCcw size={12} /> Undo
              </button>
            )}
            <button
              type="button"
              onClick={() => setEditing((v) => !v)}
              disabled={loading}
              title={loading ? "Available once the rest of the book has loaded." : undefined}
              className={`rounded px-2 py-0.5 text-[11.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${editing ? "bg-sunk text-ink" : "text-ink-3 hover:bg-sunk hover:text-ink"}`}
            >
              {editing ? "Done" : "Edit"}
            </button>
          </span>
        )}
      </div>

      {heads.length > 20 && (
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter chapters or sections…"
          aria-label="Filter contents"
          className="mb-2 h-8 w-full rounded-lg border border-rule bg-bg px-2.5 text-[12.5px] text-ink outline-none placeholder:text-ink-4 focus:border-[var(--rubric)]"
        />
      )}

      <ol ref={listRef} className="scroll-thin relative -mx-2 max-h-[58vh] overflow-y-auto overscroll-contain">
        {filteredChapters.map((g) => {
          const isExpanded = Boolean(q) || !collapsible || Boolean(expanded[g.parent.id]);
          const parentCurrent = g.parent.id === here;
          const isPart = hasParts && g.parent.level === 0 && isPartTitle(g.parent.text);
          return (
            <li key={g.parent.id} data-head={g.parent.id}>
              <div className="flex items-center">
                {collapsible && g.sections.length > 0 && (
                  <button
                    type="button"
                    aria-label={isExpanded ? "Collapse sections" : "Expand sections"}
                    aria-expanded={isExpanded}
                    onClick={() => setExpanded((m) => ({ ...m, [g.parent.id]: !isExpanded }))}
                    className="grid size-6 shrink-0 place-items-center rounded text-ink-4 hover:bg-sunk hover:text-ink"
                  >
                    <ChevronRight size={13} className={`transition-transform ${isExpanded ? "rotate-90" : ""}`} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onJump(g.parent.id)}
                  aria-current={parentCurrent ? "true" : undefined}
                  className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left pointer-coarse:py-2.5 text-[13px] hover:bg-sunk hover:text-ink aria-[current=true]:bg-sunk aria-[current=true]:font-medium aria-[current=true]:text-ink ${g.parent.level ? "pl-6 text-ink-3" : isPart ? "mt-2 font-medium text-ink-3" : "font-medium text-ink"}`}
                >
                  <span className="line-clamp-2">{g.parent.text}</span>
                  {collapsible && g.sections.length > 0 && !editing && (
                    <span className="shrink-0 text-[11px] font-normal tabular-nums text-ink-4">
                      {g.sections.length}
                    </span>
                  )}
                </button>
                {renderEditActions(g.parent)}
              </div>

              {g.sections.length > 0 && isExpanded && (
                <ol>
                  {g.sections.map((s) => (
                    <li key={s.id} data-head={s.id} className="flex items-center">
                      <button
                        type="button"
                        onClick={() => onJump(s.id)}
                        aria-current={s.id === here ? "true" : undefined}
                        className="min-w-0 flex-1 truncate rounded-md py-1.5 pl-7 pr-2 text-left pointer-coarse:py-2 text-[12.5px] text-ink-3 hover:bg-sunk hover:text-ink aria-[current=true]:bg-sunk aria-[current=true]:font-medium aria-[current=true]:text-ink"
                      >
                        {s.text}
                      </button>
                      {renderEditActions(s)}
                    </li>
                  ))}
                </ol>
              )}
            </li>
          );
        })}
        {filteredChapters.length === 0 && (
          <li className="px-3 py-4 text-center text-[12.5px] text-ink-4">No matching sections.</li>
        )}
      </ol>
      <ImportTail article={ix.article} className="mt-2 px-1" />
    </div>
  );
}
