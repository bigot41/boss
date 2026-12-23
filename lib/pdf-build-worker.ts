/// <reference lib="webworker" />

/**
 * Builds the whole book off the main thread, so reading and read-aloud do not stall while the rest of a progressive
 * import is assembled (the assembly takes seconds on a long book). It is pure over page data: no DOM.
 * In: { pages: [num, PageData][] } any number of times as pages are read, then
 * { build: { pages, hard, vision?: [num, Block[]][], fileName } }. Out: { built } or { error }.
 */

import type { Block } from "./article";
import { buildBook } from "./pdf-build";
import type { PageData } from "./pdf-geometry";

const byPage = new Map<number, PageData>();

self.onmessage = (e: MessageEvent<{ pages?: [number, PageData][]; build?: { pages: number; hard: number[]; vision?: [number, Block[]][]; fileName: string } }>) => {
  if (e.data.pages) {
    for (const [p, pd] of e.data.pages) byPage.set(p, pd);
    return;
  }
  const b = e.data.build;
  if (!b) return;
  try {
    const built = buildBook({ byPage, pages: b.pages, hard: b.hard, vision: new Map(b.vision ?? []), fileName: b.fileName });
    // In slices: one big message would be a long task for the page that unpacks it (a 1200-page book is ~4 MB).
    for (let i = 0; i < built.blocks.length; i += 1000) self.postMessage({ blocks: built.blocks.slice(i, i + 1000) });
    self.postMessage({ built: { ...built, blocks: [] } });
  } catch (err) {
    self.postMessage({ error: String(err) });
  }
};
