"use client";

import { api } from "./auth";
import { textToArticle, wordCount, type Article } from "./article";
import { shelveText } from "./shelving";
import { findCopy, marksOn, replaceCopy } from "./reread";
import { failed, NOT_ON_DEVICE } from "./progressive";
import { savePdf, saveDoc, useStore, type LibraryItem } from "./store";

/** `file`: the original, kept with a PDF. */
export type ImportResult = { ok: true; article: Article; file?: Blob } | { ok: false; error: string };

/** A link to a PDF is fetched by the server and read here, as if the file had been dropped. */
export async function importFromUrl(raw: string, onProgress?: (p: number, label?: string) => void, opts: { progressive?: boolean } = {}): Promise<ImportResult> {
  try {
    const res = await api("/api/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: raw.trim(), pdf: true }) });
    const ctype = res.headers.get("content-type") ?? "";
    if (res.ok && (ctype.includes("application/pdf") || ctype.includes("application/epub+zip"))) {
      const epub = ctype.includes("epub");
      const name = decodeURIComponent(res.headers.get("x-file-name") ?? (epub ? "book.epub" : "document.pdf"));
      const r = await importFromFile(new File([await res.blob()], name, { type: epub ? "application/epub+zip" : "application/pdf" }), onProgress, opts);
      if (r.ok) r.article.sourceUrl ??= raw.trim();
      return r;
    }
    const j = (await res.json()) as { article?: Article; error?: string };
    return j.article ? { ok: true, article: j.article } : { ok: false, error: j.error ?? "Could not import that page." };
  } catch {
    return { ok: false, error: "Could not reach the importer. Check your connection." };
  }
}

export async function importFromFile(
  file: File,
  onProgress?: (p: number, label?: string) => void,
  opts: { bypassCache?: boolean; progressive?: boolean } = {}
): Promise<ImportResult> {
  const name = file.name.toLowerCase();
  try {
    if (name.endsWith(".pdf") || file.type === "application/pdf") {
      const { pdfToArticle, PdfError } = await import("./pdf");
      try {
        return { ok: true, article: await pdfToArticle(file, onProgress, opts), file };
      } catch (e) {
        if (e instanceof PdfError) return { ok: false, error: e.message };
        throw e;
      }
    }
    if (name.endsWith(".epub") || file.type === "application/epub+zip") {
      const { epubToArticle } = await import("./epub");
      return { ok: true, article: await epubToArticle(file, onProgress), file };
    }
    if (
      name.endsWith(".docx") ||
      file.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ) {
      const { docxToArticle } = await import("./docx");
      return { ok: true, article: await docxToArticle(file, onProgress), file };
    }
    if (/\.(txt|md|markdown|text)$/.test(name) || file.type.startsWith("text/")) {
      const { smartFormatBlocks } = await import("./smart-format");
      const { formatNow } = await import("./format-hybrid");
      const a = textToArticle(await file.text(), { origin: "file" });
      if (a.title === "Untitled") a.title = file.name.replace(/\.(txt|md|markdown|text)$/i, "").replace(/[_-]+/g, " ");
      a.source = file.name;
      const formatted = smartFormatBlocks(a.blocks, { stripJunk: true });
      const article = await formatNow(
        { ...a, blocks: formatted.blocks },
        {
          cases: formatted.cases,
          overallConfidence: formatted.overallConfidence,
          bypassCache: opts.bypassCache,
        }
      );
      return { ok: true, article, file };
    }
    return { ok: false, error: "Boss reads PDF, EPUB, DOCX, .txt and .md files." };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not read that file." };
  }
}

export function importFromText(text: string): ImportResult {
  const a = textToArticle(text, { origin: "paste" });
  return a.blocks.length ? { ok: true, article: a } : { ok: false, error: "There was no readable text in that." };
}

/**
 * Saves an imported article (and a PDF's original file) and puts it on the
 * shelf; then, in the background, the library sorts it onto a topic.
 * `extra`: shelf fields known already, like a starter classic's topic and cover.
 *
 * Local add-on: a file whose name or title is already on the shelf can replace that copy (see lib/reread.ts). When it
 * does, `a.id` is set to the id of the copy it replaced, so callers that open `a.id` afterwards open the right book.
 */
export async function keep(a: Article, file?: Blob, extra?: Partial<LibraryItem>): Promise<string | null> {
  if (!a.blocks.length) return "There was no readable text in that.";
  const have = !extra && a.origin === "file" && typeof window !== "undefined" ? findCopy(a) : undefined;
  if (have) {
    const marks = marksOn(have.id);
    const { sure, tell } = await import("./question");
    const replace = await sure({
      title: "You already have this one",
      body: `“${have.title}” is on your shelf. Replacing it keeps your place and audio${marks ? `, and matches your ${marks} highlight${marks === 1 ? "" : "s"} to the new text. Any that can’t be found are removed` : ""}.`,
      yes: "Replace it",
      no: "Keep both",
    });
    if (replace) {
      // A copy with marks anywhere in the book must not be replaced by its first pages alone (the marks past them would
      // be lost): read the whole file first (reusing the pages already read) and replace with that.
      if (a.importState) {
        const whole = await wholeBook(a, file);
        if (!whole) return "Could not read the whole book to replace your copy.";
        a = whole;
      }
      a.id = have.id;
      const r = await replaceCopy(have, a, file);
      if (r.dropped) void tell("Replaced", `${r.dropped} highlight${r.dropped === 1 ? "" : "s"} could not be found in the new text and ${r.dropped === 1 ? "was" : "were"} removed.`);
      return r.error;
    }
  }
  // The rest of a partial book is read from its original: without one there is nothing to finish it from.
  if (a.importState && !file) a = { ...a, importState: failed(a.importState, NOT_ON_DEVICE) };
  if (!(await saveDoc(a))) return "This browser's storage is full. Remove something from your shelf and try again.";
  // The original is a nicety for reading it again; the text is what matters, so a failure here is quiet.
  if (file) await savePdf(a.id, file);
  useStore.getState().addToLibrary(a, wordCount(a), extra);
  if (!extra?.topic) void shelveText(a);
  // Shelved and its original saved: now the rest of a long PDF can load in the background.
  if (a.importState && file) {
    const { startFinish } = await import("./finish-import");
    void startFinish(a.id, file);
  } else if (a.origin === "file") {
    // Headings are checked straight after the import, whether or not the book is opened.
    void import("./format-hybrid").then((m) => m.polishBook(a.id)).catch(() => {});
  }
  return null;
}

/** A partial import read to the end, from the pages still in memory or else from the file. */
async function wholeBook(a: Article, file?: Blob): Promise<Article | null> {
  if (!file) return null;
  try {
    const { takeHandoff, finishBook, pdfToArticle } = await import("./pdf");
    const job = takeHandoff(file);
    if (!job) return { ...(await pdfToArticle(file as File)), id: a.id };
    try {
      return { ...(await finishBook(job, undefined, {})), id: a.id };
    } finally {
      job.release();
    }
  } catch {
    return null;
  }
}

export { looksLikeUrl } from "./links";
