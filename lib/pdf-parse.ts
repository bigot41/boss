/**
 * Reading a PDF's pages with LiteParse, shared by the import (lib/pdf.ts), its workers (lib/pdf-parse-worker.ts)
 * and the node scripts. Pages are read in 25-page chunks, the same windows the batch session used, so the
 * cross-page passes (repeated headers, duplicate images) see the same pages and the result does not change
 * however the chunks are spread over workers. Complexity (scans, hard layouts) comes with each page, so there
 * is no second pass over the file.
 */

import type { LiteParseConfig, ParsedPage } from "@llamaindex/liteparse-wasm";
import type { PageData } from "./pdf-geometry";

export { CHUNK, chunksOf } from "./progressive";

export const PARSE_CONFIG: LiteParseConfig & Record<string, unknown> = {
  ocrEnabled: false,
  outputFormat: "json",
  extractBlocks: true,
  extractTextMetadata: true,
  extractVectorGraphics: true,
  includeComplexity: true,
  imageMode: "placeholder",
  quiet: true,
};

/** What the assembler needs from one LiteParse page. */
export function toPageData(pg: ParsedPage): PageData {
  return {
    blocks: pg.blocks ?? [],
    width: pg.width,
    height: pg.height,
    vectors: pg.vectorGraphics,
    complexity: pg.complexity,
    items: (pg.textItems ?? []).map((i) => ({
      text: i.text,
      x: i.x,
      y: i.y,
      width: i.width,
      size: i.fontSize,
      height: i.height,
      fontName: i.fontName,
      fontWeight: i.fontWeight,
    })),
  };
}

type LP = typeof import("@llamaindex/liteparse-wasm");

/** Reads one window of pages. */
export async function parseChunk(lp: LP, bytes: Uint8Array, [a, b]: [number, number]): Promise<[number, PageData][]> {
  const parser = new lp.LiteParse({ ...PARSE_CONFIG, targetPages: `${a}-${b}` });
  try {
    const res = await parser.parse(bytes);
    return res.pages.map((pg) => [pg.pageNum, toPageData(pg)]);
  } finally {
    parser.free();
  }
}

/** The document's page count, without reading any page. */
export async function pageCount(lp: LP, bytes: Uint8Array): Promise<number> {
  const parser = new lp.LiteParse({ ...PARSE_CONFIG });
  try {
    const session = await parser.openBatchSession(bytes, 1);
    try {
      return session.totalPages;
    } finally {
      session.free();
    }
  } finally {
    parser.free();
  }
}

/** Config for the page screenshots the import crops tables and figures from. */
export function screenshotConfig(pages: number[], dpi: number): LiteParseConfig & Record<string, unknown> {
  return {
    ocrEnabled: false,
    outputFormat: "json",
    imageMode: "off",
    quiet: true,
    extractScreenshots: true,
    targetPages: pages.join(","),
    dpi,
  };
}

export type PageShot = { pageNum: number; png: Uint8Array };

/** PNG screenshots of the given pages, shared by the main thread and the workers. */
export async function screenshotPages(lp: LP, bytes: Uint8Array, pages: number[], dpi: number): Promise<PageShot[]> {
  const shooter = new lp.LiteParse(screenshotConfig(pages, dpi));
  try {
    return (await shooter.parse(bytes)).screenshots.map((s) => ({ pageNum: s.pageNum, png: new Uint8Array(s.imageBytes) }));
  } finally {
    shooter.free();
  }
}
