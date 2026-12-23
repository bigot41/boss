"use client";

/**
 * Local add-on: Microsoft Word (.docx) import.
 * Reads word/document.xml, word/styles.xml, footnotes/endnotes, hyperlinks,
 * tables, and embedded images, then runs smartFormatBlocks + formatNow.
 */

import { slugify, tidyTitle, undash, type Article, type Block, type Note, type Run } from "./article";
import { bytesToJpegDataUrl, guessImageMime } from "./crop-image";
import { formatNow } from "./format-hybrid";
import { smartFormatBlocks } from "./smart-format";
import { readZipBytes, readZipText, zipEntries } from "./unzip";

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
const MAX_DOCX_IMAGE_CHARS = 2_200_000;

function childByLocal(el: Element, local: string): Element | undefined {
  for (const c of Array.from(el.children)) {
    if (c.localName === local) return c;
  }
  return undefined;
}

function childrenByLocal(el: Element, local: string): Element[] {
  return Array.from(el.children).filter((c) => c.localName === local);
}

function attrVal(el: Element | undefined, local = "val"): string | undefined {
  if (!el) return undefined;
  return el.getAttributeNS(W_NS, local) ?? el.getAttribute(`w:${local}`) ?? el.getAttribute(local) ?? undefined;
}

function mergeRuns(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    if (!r.text && !r.fn) continue;
    const prev = out[out.length - 1];
    if (
      prev &&
      !prev.fn &&
      !r.fn &&
      prev.em === r.em &&
      prev.strong === r.strong &&
      prev.code === r.code &&
      prev.href === r.href
    ) {
      prev.text += r.text;
    } else {
      out.push({ ...r });
    }
  }
  if (out[0] && !out[0].fn) out[0].text = out[0].text.trimStart();
  const last = out[out.length - 1];
  if (last && !last.fn) last.text = last.text.trimEnd();
  return out.filter((r) => r.text.length > 0 || Boolean(r.fn));
}

function boolProp(rPr: Element | undefined, tag: string): boolean {
  if (!rPr) return false;
  const el = childByLocal(rPr, tag);
  if (!el) return false;
  const val = attrVal(el);
  return val !== "0" && val !== "false";
}

export async function docxToArticle(file: File, onProgress?: (p: number, label?: string) => void): Promise<Article> {
  onProgress?.(0.05, "Reading Word document");
  const buf = new Uint8Array(await file.arrayBuffer());
  const files = zipEntries(buf, "DOCX");
  const xml = (s: string) => new DOMParser().parseFromString(s, "application/xml");

  const docEntry = files.get("word/document.xml");
  if (!docEntry) throw new Error("That DOCX has no word/document.xml.");

  // Metadata from docProps/core.xml
  let docTitle: string | undefined;
  let docAuthor: string | undefined;
  try {
    const coreEntry = files.get("docProps/core.xml");
    if (coreEntry) {
      const core = xml(await readZipText(buf, coreEntry, "DOCX"));
      docTitle = core.getElementsByTagNameNS("*", "title")[0]?.textContent?.trim() || undefined;
      docAuthor = core.getElementsByTagNameNS("*", "creator")[0]?.textContent?.trim() || undefined;
    }
  } catch {}

  // Styles: map styleId -> role + italic/bold defaults
  const styleRole = new Map<string, "h2" | "h3" | "quote" | "li" | "code">();
  try {
    const stylesEntry = files.get("word/styles.xml");
    if (stylesEntry) {
      const sdoc = xml(await readZipText(buf, stylesEntry, "DOCX"));
      for (const st of Array.from(sdoc.getElementsByTagNameNS(W_NS, "style"))) {
        const id = st.getAttributeNS(W_NS, "styleId") ?? st.getAttribute("w:styleId") ?? "";
        const name = attrVal(childByLocal(st, "name")) ?? id;
        const n = name.toLowerCase();
        if (/^(title|heading ?1|heading ?2|chapter)$/.test(n) || /^heading[12]$/.test(id.toLowerCase())) styleRole.set(id, "h2");
        else if (/^(subtitle|heading ?[3-6]|section)$/.test(n) || /^heading[3-6]$/.test(id.toLowerCase())) styleRole.set(id, "h3");
        else if (n.includes("quote") || n.includes("epigraph")) styleRole.set(id, "quote");
        else if (n.includes("list")) styleRole.set(id, "li");
        else if (n.includes("code") || n.includes("preformatted")) styleRole.set(id, "code");
      }
    }
  } catch {}

  // Relationships: rId -> target (external URLs + embedded media)
  const rels = new Map<string, { target: string; external: boolean }>();
  try {
    const relEntry = files.get("word/_rels/document.xml.rels");
    if (relEntry) {
      const rdoc = xml(await readZipText(buf, relEntry, "DOCX"));
      for (const rel of Array.from(rdoc.getElementsByTagName("*"))) {
        if (rel.localName !== "Relationship") continue;
        const id = rel.getAttribute("Id") ?? "";
        const target = rel.getAttribute("Target") ?? "";
        const external = rel.getAttribute("TargetMode") === "External";
        if (id && target) rels.set(id, { target, external });
      }
    }
  } catch {}

  let embeddedImageChars = 0;
  const imageCache = new Map<string, string | null>();
  const resolveImage = async (target: string): Promise<string | null> => {
    const cleanTarget = target.replace(/^\/+/, "");
    const zipPath = cleanTarget.startsWith("word/") ? cleanTarget : `word/${cleanTarget.replace(/^\.\.\//, "")}`;
    if (imageCache.has(zipPath)) return imageCache.get(zipPath) ?? null;
    if (embeddedImageChars >= MAX_DOCX_IMAGE_CHARS) {
      imageCache.set(zipPath, null);
      return null;
    }
    const entry = files.get(zipPath);
    if (!entry) {
      imageCache.set(zipPath, null);
      return null;
    }
    const bytes = await readZipBytes(buf, entry, "DOCX");
    const dataUrl = await bytesToJpegDataUrl(bytes, guessImageMime(zipPath), {
      maxWidth: 820,
      quality: 0.74,
    });
    if (dataUrl) embeddedImageChars += dataUrl.length;
    imageCache.set(zipPath, dataUrl);
    return dataUrl;
  };

  // Extract inline runs (and figure embeds) from a <w:p>
  const extractParagraph = async (
    p: Element,
    notesMap: Record<string, Note>,
    opts: { allowImages?: boolean } = {}
  ): Promise<{ runs: Run[]; images: { src: string; alt?: string }[] }> => {
    const runs: Run[] = [];
    const images: { src: string; alt?: string }[] = [];

    const walkRun = async (r: Element, href?: string) => {
      const rPr = childByLocal(r, "rPr");
      const rStyle = attrVal(childByLocal(rPr ?? r, "rStyle"));
      const em = boolProp(rPr, "i");
      const strong = boolProp(rPr, "b");
      const code = Boolean(rStyle && styleRole.get(rStyle) === "code");

      for (const child of Array.from(r.children)) {
        const ln = child.localName;
        if (ln === "t" || ln === "delText") {
          const text = undash(child.textContent ?? "");
          if (text) {
            runs.push({
              text,
              ...(em ? { em: true } : {}),
              ...(strong ? { strong: true } : {}),
              ...(code ? { code: true } : {}),
              ...(href ? { href } : {}),
            });
          }
        } else if (ln === "tab") {
          runs.push({ text: " " });
        } else if (ln === "br" || ln === "cr") {
          runs.push({ text: " " });
        } else if (ln === "footnoteReference" || ln === "endnoteReference") {
          const noteId = attrVal(child, "id");
          const prefix = ln === "footnoteReference" ? "fn" : "en";
          const key = noteId ? `${prefix}${noteId}` : "";
          if (key && notesMap[key]) {
            runs.push({ text: "", fn: key, label: notesMap[key].label });
          }
        } else if ((ln === "drawing" || ln === "pict") && opts.allowImages) {
          const blips = Array.from(child.getElementsByTagNameNS(A_NS, "blip"));
          for (const blip of blips) {
            const rid = blip.getAttributeNS(R_NS, "embed") ?? blip.getAttribute("r:embed");
            const rel = rid ? rels.get(rid) : undefined;
            if (rel && !rel.external) {
              const src = await resolveImage(rel.target);
              if (src) {
                const docPr = child.getElementsByTagName("*").item(0);
                const alt = docPr?.getAttribute("descr") || docPr?.getAttribute("name") || undefined;
                images.push({ src, ...(alt ? { alt } : {}) });
              }
            }
          }
        }
      }
    };

    for (const child of Array.from(p.children)) {
      if (child.localName === "r") {
        await walkRun(child);
      } else if (child.localName === "hyperlink") {
        const rid = child.getAttributeNS(R_NS, "id") ?? child.getAttribute("r:id");
        const rel = rid ? rels.get(rid) : undefined;
        const href = rel?.external && /^https?:/i.test(rel.target) ? rel.target : undefined;
        for (const hr of childrenByLocal(child, "r")) {
          await walkRun(hr, href);
        }
      }
    }

    return { runs: mergeRuns(runs), images };
  };

  // Load Word footnotes + endnotes first so inline markers link cleanly
  const notes: Record<string, Note> = {};
  for (const [entryPath, tagName, prefix] of [
    ["word/footnotes.xml", "footnote", "fn"],
    ["word/endnotes.xml", "endnote", "en"],
  ] as const) {
    const entry = files.get(entryPath);
    if (!entry) continue;
    try {
      const ndoc = xml(await readZipText(buf, entry, "DOCX"));
      let seq = 0;
      for (const fnEl of Array.from(ndoc.getElementsByTagNameNS(W_NS, tagName))) {
        const id = fnEl.getAttributeNS(W_NS, "id") ?? fnEl.getAttribute("w:id") ?? "";
        const type = fnEl.getAttributeNS(W_NS, "type") ?? fnEl.getAttribute("w:type") ?? "";
        if (!id || type === "separator" || type === "continuationSeparator" || id === "-1" || id === "0") continue;
        seq++;
        const noteRuns: Run[] = [];
        for (const np of childrenByLocal(fnEl, "p")) {
          const { runs } = await extractParagraph(np, {}, { allowImages: false });
          if (noteRuns.length && runs.length) noteRuns.push({ text: " " });
          noteRuns.push(...runs);
        }
        const cleaned = mergeRuns(noteRuns);
        if (cleaned.length) {
          notes[`${prefix}${id}`] = { label: String(seq), runs: cleaned };
        }
      }
    } catch {}
  }

  onProgress?.(0.35, "Parsing Word sections and tables");
  const doc = xml(await readZipText(buf, docEntry, "DOCX"));
  const body = doc.getElementsByTagNameNS(W_NS, "body")[0] ?? doc.documentElement;
  const rawBlocks: Block[] = [];

  const bodyChildren = Array.from(body.children);
  for (let idx = 0; idx < bodyChildren.length; idx++) {
    const el = bodyChildren[idx];
    if (el.localName === "p") {
      const pPr = childByLocal(el, "pPr");
      const pStyleId = attrVal(childByLocal(pPr ?? el, "pStyle"));
      const outlineLvlStr = attrVal(childByLocal(pPr ?? el, "outlineLvl"));
      const outlineLvl = outlineLvlStr !== undefined ? Number(outlineLvlStr) : undefined;
      const role = pStyleId ? styleRole.get(pStyleId) : undefined;
      const isList = role === "li" || Boolean(pPr && childByLocal(pPr, "numPr"));
      const isCentered = attrVal(childByLocal(pPr ?? el, "jc")) === "center";

      const { runs, images } = await extractParagraph(el, notes, { allowImages: true });
      for (const img of images) {
        const altLow = (img.alt ?? "").toLowerCase();
        rawBlocks.push({
          id: "",
          type: "figure",
          runs: [],
          src: img.src,
          ...(img.alt ? { alt: img.alt } : {}),
          figureKind: /chart|graph/.test(altLow) ? "chart" : /diagram/.test(altLow) ? "diagram" : /table/.test(altLow) ? "table" : "image",
        });
      }
      if (!runs.length) continue;

      let type: Block["type"] = "p";
      if (role === "h2" || outlineLvl === 0 || outlineLvl === 1) type = "h2";
      else if (role === "h3" || (outlineLvl !== undefined && outlineLvl >= 2 && outlineLvl <= 5)) type = "h3";
      else if (role === "quote") type = "quote";
      else if (role === "code") type = "pre";
      else if (isList) type = "li";
      else if (isCentered && runs.every((r) => r.strong || !r.text.trim()) && runs.map((r) => r.text).join("").length < 85) {
        type = "h3";
      }

      rawBlocks.push({ id: "", type, runs });
    } else if (el.localName === "tbl") {
      const rows: string[][] = [];
      for (const tr of childrenByLocal(el, "tr").slice(0, 80)) {
        const cells: string[] = [];
        for (const tc of childrenByLocal(tr, "tc").slice(0, 12)) {
          const parts: string[] = [];
          for (const tp of childrenByLocal(tc, "p")) {
            const { runs } = await extractParagraph(tp, notes, { allowImages: false });
            const t = runs.map((r) => r.text).join("").trim();
            if (t) parts.push(t);
          }
          cells.push(parts.join(" "));
        }
        if (cells.some(Boolean)) rows.push(cells);
      }
      const cols = Math.max(0, ...rows.map((r) => r.length));
      if (rows.length >= 2 && cols >= 2) {
        const normRows = rows.map((r) => [...r, ...Array(cols - r.length).fill("")]);
        rawBlocks.push({ id: "", type: "table", runs: [], rows: normRows, head: true });
      } else if (rows.length >= 1) {
        // Single-column layout box in Word -> unwrap its text instead of dropping
        for (const r of rows) {
          const text = r.filter(Boolean).join(" ").trim();
          if (text) rawBlocks.push({ id: "", type: "p", runs: [{ text }] });
        }
      }
    }
  }

  if (!rawBlocks.length) throw new Error("There was no readable text in that DOCX.");

  onProgress?.(0.85, "Formatting structure");
  const formatted = smartFormatBlocks(rawBlocks);
  const title = tidyTitle(docTitle || file.name.replace(/\.docx$/i, "").replace(/[_-]+/g, " "));

  const baseArticle: Article = {
    id: `${slugify(title)}-${Math.random().toString(36).slice(2, 7)}`,
    title,
    ...(docAuthor ? { author: docAuthor } : {}),
    source: file.name,
    blocks: formatted.blocks,
    ...(Object.keys(notes).length ? { notes } : {}),
    origin: "file",
    addedAt: Date.now(),
  };

  return formatNow(baseArticle, {
    cases: formatted.cases,
    overallConfidence: formatted.overallConfidence,
  });
}
