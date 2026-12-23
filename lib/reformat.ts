"use client";

import type { Article } from "./article";
import { formatNow } from "./format-hybrid";
import { importFromFile } from "./import";
import { replaceCopy } from "./reread";
import { smartFormatBlocks } from "./smart-format";
import { loadDoc, loadPdf, useStore } from "./store";

export type ReformatResult = { error: string | null; dropped: number; article?: Article };

function guessFileName(doc: Article): string {
  const src = doc.source?.replace(/,\s*first\s+\d+\s+pages$/i, "").trim();
  if (src && /\.(pdf|epub|docx|txt|md|markdown)$/i.test(src)) return src;
  if (src && /pdf/i.test(src)) return `${src}.pdf`;
  return `${doc.title || "document"}.pdf`;
}

function guessMime(name: string, blobType?: string): string {
  if (blobType) return blobType;
  const low = name.toLowerCase();
  if (low.endsWith(".pdf")) return "application/pdf";
  if (low.endsWith(".epub")) return "application/epub+zip";
  if (low.endsWith(".docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (low.endsWith(".md") || low.endsWith(".markdown")) return "text/markdown";
  return "text/plain";
}

/**
 * Re-run smart formatting on a library book: from its original file when this device has it, else on its stored
 * blocks. Reading place, highlights and notes are re-anchored (lib/reread.ts). The model pass, if the book needs
 * one, runs afterwards in the background like after an import (lib/format-hybrid.ts finishFormatting).
 */
export async function reformatBook(
  id: string,
  opts: { bypassCache?: boolean; onProgress?: (pct: number, label?: string) => void } = {}
): Promise<ReformatResult> {
  const doc = await loadDoc(id);
  const item = useStore.getState().library.find((x) => x.id === id);
  if (!doc || !item) return { error: "Book not found on this device.", dropped: 0 };
  if (doc.importState) return { error: "Still loading the rest of this book. Try again when it is done.", dropped: 0 };

  const orig = await loadPdf(id);
  let fresh: Article;
  if (orig) {
    const fileName = guessFileName(doc);
    const file = new File([orig], fileName, { type: guessMime(fileName, orig.type) });
    opts.onProgress?.(0.05, `Re-reading ${fileName}`);
    const res = await importFromFile(file, opts.onProgress, { bypassCache: opts.bypassCache });
    if (!res.ok) return { error: res.error, dropped: 0 };
    fresh = {
      ...res.article,
      title: doc.title,
      author: doc.author ?? res.article.author,
      image: doc.image ?? res.article.image,
      sourceUrl: doc.sourceUrl ?? res.article.sourceUrl,
    };
  } else {
    opts.onProgress?.(0.3, "Cleaning paragraphs & headings");
    const formatted = smartFormatBlocks(doc.blocks, { stripJunk: doc.origin === "file" });
    fresh = await formatNow(
      { ...doc, blocks: formatted.blocks },
      { cases: formatted.cases, overallConfidence: formatted.overallConfidence, bypassCache: opts.bypassCache }
    );
  }

  const saved: Article = { ...fresh, id: doc.id, addedAt: item.addedAt ?? doc.addedAt ?? fresh.addedAt };
  const rep = await replaceCopy(item, saved, orig ?? undefined);
  if (rep.error) return { error: rep.error, dropped: 0 };
  window.dispatchEvent(new CustomEvent<Article>("gloss:text-replaced", { detail: saved }));
  return { error: null, dropped: rep.dropped, article: saved };
}
