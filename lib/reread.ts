"use client";

import { wordCount, type Article } from "./article";
import { createRemapContext, remapAnchor, remapProgress, warmRemapContext } from "./reanchor";
import { loadDoc, notesReady, savePdf, useStore, type LibraryItem } from "./store";

/**
 * Reading or re-formatting a book over the copy already on the shelf.
 * The article id stays, so shelf metadata, saved place, highlights, notes,
 * and unchanged audio clips stay intact via multi-tier fuzzy anchor remapping.
 */

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const file = (s?: string) => (s ?? "").replace(/,\s*first \d+ pages$/i, "").trim().toLowerCase();

const GENERIC = /^(document|untitled|download|scan|scanned|file|book|ebook|new document|microsoft word|doc\d*|print)$/i;

export function findCopy(a: Article): LibraryItem | undefined {
  const t = norm(a.title);
  const words = wordCount(a);
  return useStore
    .getState()
    .library.find(
      (x) =>
        x.id !== a.id &&
        x.origin === "file" &&
        ((a.source && file(x.source) === file(a.source)) ||
          (t.length > 3 &&
            !GENERIC.test(t) &&
            norm(x.title) === t &&
            Math.abs(x.words - words) <= 0.25 * Math.max(x.words, words)))
    );
}

export function marksOn(id: string): number {
  const st = useStore.getState();
  return (st.highlights[id]?.length ?? 0) + (st.glosses[id]?.filter((g) => g.anchor).length ?? 0);
}

export async function replaceCopy(
  existing: LibraryItem,
  fresh: Article,
  original?: Blob
): Promise<{ error: string | null; dropped: number }> {
  await notesReady();
  const st = useStore.getState();
  const old = (await loadDoc(existing.id)) ?? null;
  const next: Article = { ...fresh, id: existing.id, addedAt: existing.addedAt ?? fresh.addedAt };
  if (!(await st.updateText(next, wordCount(next)))) {
    return { error: "This browser's storage is full. Remove something from your shelf and try again.", dropped: 0 };
  }
  if (original) await savePdf(existing.id, original);
  if (next.source !== existing.source) st.shelve(existing.id, { source: next.source });

  const ctx = createRemapContext(old, next);
  // Moving marks over a long book looks through every block; do that preparation in slices, not as one long task.
  if (marksOn(existing.id) || useStore.getState().progress[existing.id]) await warmRemapContext(ctx);

  const p = useStore.getState().progress[existing.id];
  if (p) {
    useStore.getState().setProgress(existing.id, remapProgress(p, ctx));
  }

  let dropped = 0;
  const s2 = useStore.getState();
  // One mark that cannot be found searches widely: let the page run between marks.
  let t = performance.now();
  const tick = async () => {
    if (performance.now() - t < 25) return;
    await new Promise((r) => setTimeout(r));
    t = performance.now();
  };
  for (const h of s2.highlights[existing.id] ?? []) {
    const a = remapAnchor(h.anchor, ctx);
    if (!a) {
      dropped++;
      s2.removeHighlight(existing.id, h.id);
    } else if (a !== h.anchor) {
      s2.updateHighlight(existing.id, h.id, { anchor: a });
    }
    await tick();
  }
  for (const g of s2.glosses[existing.id] ?? []) {
    if (!g.anchor) continue;
    const a = remapAnchor(g.anchor, ctx);
    if (!a) {
      dropped++;
      s2.removeGloss(existing.id, g.id);
    } else if (a !== g.anchor) {
      s2.updateGloss(existing.id, g.id, (x) => ({ ...x, anchor: a }));
    }
    await tick();
  }
  return { error: null, dropped };
}
