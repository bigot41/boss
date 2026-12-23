"use client";

/**
 * Local add-on: EPUB books, read in the browser like a PDF.
 * Extracts XHTML chapters in spine order plus size-capped in-zip images,
 * runs Gloss's smart formatting pass and confidence-gated hybrid adjudication.
 */

import { slugify, tidyTitle, type Article, type Block } from "./article";
import { bytesToJpegDataUrl, guessImageMime } from "./crop-image";
import { formatNow } from "./format-hybrid";
import { htmlToBlocks } from "./html-to-blocks";
import { smartFormatBlocks } from "./smart-format";
import { readZipBytes, readZipText, resolveZipPath, zipEntries } from "./unzip";

const EPUB_BASE_ORIGIN = "https://gloss-epub.invalid/";
const MAX_EPUB_IMAGE_CHARS = 2_200_000;

export async function epubToArticle(file: File, onProgress?: (p: number, label?: string) => void): Promise<Article> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const files = zipEntries(buf, "EPUB");
  const get = async (path: string) => {
    const e = files.get(path);
    if (!e) throw new Error(`That EPUB is missing ${path}.`);
    return readZipText(buf, e, "EPUB");
  };
  const xml = (s: string) => new DOMParser().parseFromString(s, "application/xml");

  const container = xml(await get("META-INF/container.xml"));
  const opfPath = container.querySelector("rootfile")?.getAttribute("full-path");
  if (!opfPath) throw new Error("That EPUB has no table of contents (OPF).");
  const opf = xml(await get(opfPath));

  const meta = (tag: string) => opf.getElementsByTagNameNS("*", tag)[0]?.textContent?.trim() || undefined;
  const manifest = new Map<string, { href: string; type: string }>();
  for (const item of Array.from(opf.getElementsByTagNameNS("*", "item"))) {
    manifest.set(item.getAttribute("id") ?? "", {
      href: item.getAttribute("href") ?? "",
      type: item.getAttribute("media-type") ?? "",
    });
  }
  const spine = Array.from(opf.getElementsByTagNameNS("*", "itemref"))
    .map((r) => manifest.get(r.getAttribute("idref") ?? ""))
    .filter((m): m is { href: string; type: string } => Boolean(m && /html/.test(m.type)));
  if (!spine.length) throw new Error("There were no chapters in that EPUB.");

  // Chapter names from the book's own table of contents (EPUB 3 nav, else EPUB 2 NCX), by file.
  const labels = new Map<string, string>();
  try {
    const items = Array.from(opf.getElementsByTagNameNS("*", "item"));
    const nav = items.find((it) => /\bnav\b/.test(it.getAttribute("properties") ?? ""));
    const ncx = items.find((it) => it.getAttribute("media-type") === "application/x-dtbncx+xml");
    if (nav) {
      const navPath = resolveZipPath(opfPath, nav.getAttribute("href") ?? "");
      const doc = new DOMParser().parseFromString(await get(navPath), "application/xhtml+xml");
      for (const a of Array.from(doc.getElementsByTagName("a"))) {
        const p = resolveZipPath(navPath, a.getAttribute("href") ?? "");
        const t = a.textContent?.replace(/\s+/g, " ").trim();
        if (t && !labels.has(p)) labels.set(p, t);
      }
    } else if (ncx) {
      const ncxPath = resolveZipPath(opfPath, ncx.getAttribute("href") ?? "");
      const doc = xml(await get(ncxPath));
      for (const np of Array.from(doc.getElementsByTagNameNS("*", "navPoint"))) {
        const p = resolveZipPath(ncxPath, np.getElementsByTagNameNS("*", "content")[0]?.getAttribute("src") ?? "");
        const t = np.getElementsByTagNameNS("*", "text")[0]?.textContent?.replace(/\s+/g, " ").trim();
        if (t && !labels.has(p)) labels.set(p, t);
      }
    }
  } catch {
    // No usable table of contents: the chapters' own headings will do.
  }

  let embeddedImageChars = 0;
  const imageCache = new Map<string, string | null>();
  const resolveImage = async (zipPath: string): Promise<string | null> => {
    if (imageCache.has(zipPath)) return imageCache.get(zipPath) ?? null;
    if (embeddedImageChars >= MAX_EPUB_IMAGE_CHARS) {
      imageCache.set(zipPath, null);
      return null;
    }
    const entry = files.get(zipPath);
    if (!entry) {
      imageCache.set(zipPath, null);
      return null;
    }
    const bytes = await readZipBytes(buf, entry, "EPUB");
    const dataUrl = await bytesToJpegDataUrl(bytes, guessImageMime(zipPath), {
      maxWidth: 800,
      quality: 0.74,
    });
    if (dataUrl) embeddedImageChars += dataUrl.length;
    imageCache.set(zipPath, dataUrl);
    return dataUrl;
  };

  const blocks: Block[] = [];
  for (let i = 0; i < spine.length; i++) {
    onProgress?.((i / spine.length) * 0.85, `Reading chapter ${i + 1} of ${spine.length}`);
    const path = resolveZipPath(opfPath, spine[i].href);
    if (!files.has(path)) continue;
    const html = await get(path);
    let doc = new DOMParser().parseFromString(html, "application/xhtml+xml");
    if (doc.getElementsByTagName("parsererror").length) doc = new DOMParser().parseFromString(html, "text/html");
    const body = doc.getElementsByTagName("body")[0];
    if (!body) continue;

    // Resolve relative paths cleanly via a synthetic origin, then materialize in-zip images.
    const chapterRaw = htmlToBlocks(body as never, `${EPUB_BASE_ORIGIN}${path}`);
    const chapter: Block[] = [];
    for (const b of chapterRaw) {
      if (b.type === "figure" && b.src?.startsWith(EPUB_BASE_ORIGIN)) {
        const zipPath = decodeURIComponent(b.src.slice(EPUB_BASE_ORIGIN.length));
        const dataUrl = await resolveImage(zipPath);
        if (!dataUrl) continue;
        const altLow = (b.alt ?? "").toLowerCase();
        const figureKind = /chart|graph/.test(altLow) ? "chart" : /diagram/.test(altLow) ? "diagram" : /table/.test(altLow) ? "table" : "image";
        chapter.push({ ...b, src: dataUrl, figureKind });
        continue;
      }
      chapter.push(b);
    }

    const label = labels.get(path);
    if (label && chapter.length && chapter[0].type !== "h2" && chapter[0].type !== "h3") {
      chapter.unshift({ id: "", type: "h2", runs: [{ text: label }] });
    }
    blocks.push(...chapter);
  }
  if (!blocks.length) throw new Error("There was no readable text in that EPUB.");

  onProgress?.(0.9, "Formatting structure");
  const formatted = smartFormatBlocks(blocks);
  const title = tidyTitle(meta("title") ?? file.name.replace(/\.epub$/i, "").replace(/[_-]+/g, " "));

  const baseArticle: Article = {
    id: `${slugify(title)}-${Math.random().toString(36).slice(2, 7)}`,
    title,
    author: meta("creator"),
    source: file.name,
    blocks: formatted.blocks,
    origin: "file",
    addedAt: Date.now(),
  };

  return formatNow(baseArticle, {
    cases: formatted.cases,
    overallConfidence: formatted.overallConfidence,
  });
}
