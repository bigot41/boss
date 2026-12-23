/// <reference lib="webworker" />

/**
 * One PDF reader of several: lib/pdf.ts hands each free reader the next 25-page chunk of the book.
 * In: { bytes, wasm } once, then { chunk } per chunk. Out: { chunk, pages } or { chunk, error } per chunk.
 * The same worker then takes { shots: pageNums, dpi } jobs for the table/figure captures.
 * Out: { shots: [{ pageNum, png }] } (png buffers transferred) or { error }.
 */

import init, * as lp from "@llamaindex/liteparse-wasm";
import { parseChunk, screenshotPages } from "./pdf-parse";

let ready: Promise<unknown> | null = null;
let bytes: Uint8Array | null = null;

self.onmessage = async (e: MessageEvent<{ bytes?: Uint8Array; wasm?: string; chunk?: [number, number]; shots?: number[]; dpi?: number }>) => {
  const { chunk, shots, dpi } = e.data;
  if (e.data.bytes && e.data.wasm) {
    bytes = e.data.bytes;
    ready = init({ module_or_path: e.data.wasm });
    return;
  }
  if (shots) {
    try {
      await ready;
      const out = await screenshotPages(lp, bytes!, shots, dpi ?? 135);
      self.postMessage({ shots: out }, out.map((s) => s.png.buffer as ArrayBuffer));
    } catch (err) {
      self.postMessage({ error: String(err) });
    }
    return;
  }
  if (!chunk) return;
  try {
    await ready;
    self.postMessage({ chunk, pages: await parseChunk(lp, bytes!, chunk) });
  } catch (err) {
    self.postMessage({ chunk, error: String(err) });
  }
};
