"use client";

/**
 * The background half of a progressive PDF import (lib/progressive.ts, lib/pdf.ts partialBook).
 *
 * The book was saved and opened with its first pages and `importState: partial`. `startFinish(id)` reads the rest:
 * from the reader still in memory when the import just ran (the file's `PdfJob`, handed over by pdfToArticle), or,
 * after a reload, from the original file kept on this device. It then runs the same full pipeline a one-pass import
 * runs (`finishBook`, assembling in a worker), and swaps the result in with `replaceCopy`, which moves the reading
 * place and highlights onto it. The reader and read-aloud pick the new text up from `gloss:text-replaced`.
 *
 * One book at a time; a book already being finished is not started twice.
 */

import { useSyncExternalStore } from "react";
import type { Article } from "./article";
import { failed, isPartial, NOT_ON_DEVICE, retry } from "./progressive";
import { replaceCopy } from "./reread";
import { loadDoc, loadPdf, saveDoc, useStore } from "./store";

type Progress = { pagesRead: number; total: number };
const progress = new Map<string, Progress>();
const subs = new Set<() => void>();
const running = new Set<string>();
let chain: Promise<void> = Promise.resolve();

function setProgress(id: string, p: Progress | null) {
  if (p) progress.set(id, p);
  else progress.delete(id);
  for (const f of subs) f();
}

/** Pages read so far of a book being finished in this session (null when none is). */
export function useImportProgress(id: string): Progress | null {
  return useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => progress.get(id) ?? null,
    () => null
  );
}

/** Whether this book's rest is being loaded right now. */
export const isFinishing = (id: string) => running.has(id);

const notify = (a: Article) => window.dispatchEvent(new CustomEvent<Article>("gloss:text-replaced", { detail: a }));

/** The rest of the book could not be loaded: say so on the book (the reader shows it; read-aloud stops waiting). */
async function fail(id: string, message: string) {
  const doc = await loadDoc(id);
  if (!doc?.importState || !useStore.getState().library.some((x) => x.id === id)) return;
  const next: Article = { ...doc, importState: failed(doc.importState, message) };
  if (await saveDoc(next)) notify(next);
}

/**
 * Loads the rest of a partial book and swaps it in. Call it once the book is on the shelf and its original is saved,
 * and again whenever a partial book is opened (a reload or a restart left it unfinished). `file` is the File the
 * import read, so the parse still in memory is reused; without it the original is read from this device.
 */
export function startFinish(id: string, file?: Blob): Promise<void> {
  if (running.has(id)) return Promise.resolve();
  running.add(id);
  chain = chain.then(() => run(id, file)).catch(() => {}).finally(() => running.delete(id));
  return chain;
}

async function run(id: string, file?: Blob) {
  const { openPdf, finishBook, takeHandoff, PdfError } = await import("./pdf");
  const handed = file ? takeHandoff(file) : undefined;
  const exists = () => useStore.getState().library.some((x) => x.id === id);
  let job = handed;
  let unsub = () => {};
  try {
    const doc = await loadDoc(id);
    if (!doc || !isPartial(doc) || !exists()) return;
    const state = doc.importState!;
    if (state.error) {
      // Opened again after a failure: try again, from a clean state.
      const again: Article = { ...doc, importState: retry(state) };
      if (await saveDoc(again)) notify(again);
    }
    setProgress(id, { pagesRead: state.pagesRead, total: state.totalPages });
    if (!job) {
      const orig = await loadPdf(id);
      if (!orig) return void (await fail(id, NOT_ON_DEVICE));
      const name = file instanceof File ? file.name : (doc.source ?? "").replace(/,\s*first\s+\d+\s+pages$/i, "").trim() || `${doc.title}.pdf`;
      job = await openPdf(orig, name, { builder: true });
    }
    const j = job;
    j.listeners.add((done) => setProgress(id, { pagesRead: Math.max(state.pagesRead, Math.min(done, j.pages)), total: j.pages }));
    // Deleted from the shelf while it loads: stop reading, quietly.
    unsub = useStore.subscribe((st) => !st.library.some((x) => x.id === id) && j.release());
    for (const l of j.listeners) l(j.byPage.size);

    const article = await finishBook(j, undefined, {}, true);

    const latest = await loadDoc(id);
    const item = useStore.getState().library.find((x) => x.id === id);
    if (!latest || !item || !isPartial(latest)) return;
    // What the reader set on the shelf copy stays: a rename, the link it came from, a cover.
    const renamed = item.title !== latest.title;
    const fresh: Article = {
      ...article,
      id,
      title: renamed ? item.title : article.title,
      author: latest.author ?? article.author,
      published: latest.published ?? article.published,
      dek: latest.dek ?? article.dek,
      image: latest.image ?? article.image,
      sourceUrl: latest.sourceUrl ?? article.sourceUrl,
      addedAt: latest.addedAt ?? article.addedAt,
    };
    const rep = await replaceCopy(item, fresh);
    if (rep.error) return void (await fail(id, rep.error));
    if (!renamed && fresh.title !== item.title) useStore.getState().shelve(id, { title: fresh.title });
    notify(fresh);
    void import("./format-hybrid").then((m) => m.polishBook(id)).catch(() => {});
  } catch (e) {
    if (exists()) await fail(id, e instanceof PdfError ? e.message : "Could not load the rest of this book.");
  } finally {
    unsub();
    job?.release();
    setProgress(id, null);
  }
}
