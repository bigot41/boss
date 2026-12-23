"use client";

import { useEffect } from "react";
import type { Article } from "@/lib/article";
import { useImportProgress } from "@/lib/finish-import";
import { isPartial } from "@/lib/progressive";

/** The line shown while the rest of a long PDF loads: pages read so far, or why it stopped. */
export function importLine(article: Article, read: { pagesRead: number; total: number } | null): string | null {
  const s = article.importState;
  if (!s || s.error) return null;
  const n = Math.max(s.pagesRead, read?.pagesRead ?? 0);
  const total = read?.total ?? s.totalPages;
  // Every page is read; what is left is assembling and saving the book.
  if (read && n >= total) return "Putting the book together…";
  return `Loading the rest of the book (${n} of ${read?.total ?? s.totalPages} pages)…`;
}

/**
 * Where the loaded text ends in a partial book: a quiet line while the rest arrives, or the reason it did not
 * (with a way to try again). Opening a partial book also starts loading the rest if nothing is doing so yet:
 * a reload or an app restart left it unfinished.
 */
export function ImportTail({ article, className = "" }: { article: Article; className?: string }) {
  const read = useImportProgress(article.id);
  const partial = isPartial(article);
  const error = article.importState?.error;

  // Once per opening, even after an earlier failure (it clears the error first); not again when a run fails now.
  useEffect(() => {
    if (partial) void import("@/lib/finish-import").then((m) => m.startFinish(article.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partial, article.id]);

  if (!partial) return null;
  const line = importLine(article, read);
  return (
    <p role="status" aria-live="polite" className={`text-[13px] leading-snug text-ink-3 ${line ? "animate-pulse" : ""} ${className}`}>
      {line ?? (
        <>
          <span className="text-rubric-text">{error}</span>{" "}
          {error !== undefined && !error.includes("Import the file again") && (
            <button
              type="button"
              onClick={() => void import("@/lib/finish-import").then((m) => m.startFinish(article.id))}
              className="font-medium text-ink-2 underline decoration-rule-strong underline-offset-4 hover:text-ink"
            >
              Try again
            </button>
          )}
        </>
      )}
    </p>
  );
}
