"use client";

import { allowance, resetTime, spent, take, usable } from "./allowance";
import { api } from "./auth";
import { markdownBlocks, slugify, type Article, type Block } from "./article";
import { canvasRegionToJpegDataUrl } from "./crop-image";
import { formatNow } from "./format-hybrid";
import { analyse, buildBook, type Built } from "./pdf-build";
import type { PageData } from "./pdf-geometry";
import { CHUNK, pageCount, parseChunk, screenshotPages, type PageShot } from "./pdf-parse";
import { PHASE1_PAGES, partial, phase1Pages, schedule, useProgressive, wouldOcr } from "./progressive";

/** Whole books: a long novel runs past 1000 pages. */
const PDF_MAX_PAGES = 2000;
const WASM = "/liteparse-2.15.1.wasm";
const VISION_AT_ONCE = 6;
const CROP_BATCH = 8;
const VISION_PX = 1600;
const MAX_TOTAL_CROP_CHARS = 2_400_000;

export class PdfError extends Error {
}

export type PdfProgress = (pct: number, label?: string) => void;

type LP = typeof import("@llamaindex/liteparse-wasm");
let lib: Promise<LP> | null = null;
function liteparse(): Promise<LP> {
  lib ??= import("@llamaindex/liteparse-wasm").then(async (m) => {
    await m.default({ module_or_path: WASM });
    return m;
  });
  lib.catch(() => (lib = null));
  return lib;
}

const failed = (e: unknown) =>
  new PdfError(
    /password/i.test(String(e))
      ? "This PDF is password protected. Remove the password and try again."
      : "Could not read this PDF."
  );

/** One PDF being read: its bytes, the workers reading it, and the pages read so far. */
export type PdfJob = {
  lp: LP;
  bytes: Uint8Array;
  name: string;
  /** Pages of the book (capped at PDF_MAX_PAGES) and of the file. */
  pages: number;
  total: number;
  byPage: Map<number, PageData>;
  /** Pages 1..PHASE1_PAGES are all in (or their windows have failed). */
  first: Promise<void>;
  /** Every window is read. Rejects when the first page cannot be read at all. */
  all: Promise<Map<number, PageData>>;
  /** Called with the number of pages read so far. */
  listeners: Set<(done: number) => void>;
  /** Readers that have finished and are free for figure captures. */
  idle: Worker[];
  /** Every worker started for this job, to stop them. */
  live: Worker[];
  /** A worker holding the pages for the off-main-thread assembly (progressive imports only). */
  builder: Worker | null;
  /** Resolves when the job is released, so a waiter on a stopped read does not hang. */
  gone: Promise<void>;
  release: () => void;
};

/** Jobs of progressive imports whose first half was returned, by the file they came from; claimed by lib/finish-import.ts. */
const handoffs = new WeakMap<Blob, PdfJob>();
const HANDOFF_MS = 3 * 60_000;

/** The in-flight read of this file, if the first half of its import left one. */
export function takeHandoff(file: Blob): PdfJob | undefined {
  const job = handoffs.get(file);
  handoffs.delete(file);
  return job;
}

/** Starts reading a PDF: page count, limits, and every window of pages on the worker pool. */
export async function openPdf(file: Blob, name: string, opts: { builder?: boolean } = {}): Promise<PdfJob> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const lp = await liteparse();
  let total: number;
  try {
    total = await pageCount(lp, bytes);
  } catch (e) {
    throw failed(e);
  }
  const pages = Math.min(total, PDF_MAX_PAGES);
  let goneNow = () => {};
  const gone = new Promise<void>((r) => (goneNow = r));
  const job: PdfJob = {
    lp,
    bytes,
    name,
    pages,
    total,
    byPage: new Map(),
    first: Promise.resolve(),
    all: Promise.resolve(new Map()),
    listeners: new Set(),
    idle: [],
    live: [],
    builder: null,
    gone,
    release: () => {
      for (const w of job.live) w.terminate();
      job.builder?.terminate();
      job.live = [];
      job.idle = [];
      job.builder = null;
      goneNow();
    },
  };
  // The builder worker is for the background half of a progressive import only: not for short books, and not when
  // the import turns out to be one pass (pdfToArticle stops it then).
  if (useProgressive(pages, opts.builder) && typeof Worker !== "undefined") {
    try {
      job.builder = new Worker(new URL("./pdf-build-worker.ts", import.meta.url), { type: "module" });
    } catch {}
  }
  readPages(job);
  job.all.catch(() => {});
  return job;
}

export async function pdfToArticle(
  file: File,
  onProgress?: PdfProgress,
  opts: { bypassCache?: boolean; progressive?: boolean } = {}
): Promise<Article> {
  // The reader workers stay alive for the figure captures; always shut them down, unless a progressive import
  // hands them on to the background half.
  const job = await openPdf(file, file.name, { builder: opts.progressive });
  let handed = false;
  try {
    const label = `${job.pages} page${job.pages === 1 ? "" : "s"}`;
    onProgress?.(0, `Reading ${label}`);
    if (useProgressive(job.pages, opts.progressive)) {
      job.listeners.add((done) => onProgress?.(Math.min(0.7, (done / PHASE1_PAGES) * 0.7), "Reading the first pages"));
      // Anything that goes wrong in the quick first half just means the book is read in one pass.
      const first = await partialBook(job, onProgress).catch(() => null);
      if (first) {
        handed = true;
        handoffs.set(file, job);
        void job.all.then(
          () => setTimeout(() => handoffs.get(file) === job && (handoffs.delete(file), job.release()), HANDOFF_MS),
          () => (handoffs.delete(file), job.release())
        );
        onProgress?.(1, "Ready");
        return first;
      }
      job.listeners.clear();
      job.builder?.terminate();
      job.builder = null;
    }
    job.listeners.add((done) => onProgress?.((done / job.pages) * 0.6, `Reading ${label}`));
    return await finishBook(job, onProgress, opts);
  } finally {
    if (!handed) job.release();
  }
}

/**
 * Phase 1 of a progressive import: the book as far as its first pages, ready to open. Null when that is not
 * possible (unreadable pages that need the vision pass, no text in the first pages): the caller then imports in one pass.
 * No model cases are built and `formatMeta` is left unset, so no background AI pass starts on a text that is about to be replaced.
 */
export async function partialBook(job: PdfJob, onProgress?: PdfProgress): Promise<Article | null> {
  await job.first;
  const p1 = phase1Pages(job.pages);
  const sub = new Map([...job.byPage].filter(([p]) => p <= p1));
  if (sub.size < p1) return null;
  // Vision is only for what a one-pass import would send to it; other image-only pages (a cover, plates) become figures.
  const unreadable = analyse(sub).unreadable.length;
  if (wouldOcr(job.pages, Math.ceil((unreadable * job.pages) / p1))) return null;
  onProgress?.(0.72, "Formatting the first pages");
  await new Promise((r) => setTimeout(r));
  const built = buildBook({ byPage: sub, pages: p1, hard: [], fileName: job.name });
  if (!built.blocks.length) return null;
  // The workers are busy reading the rest, so no figure is captured now: each gets a light placeholder of the right
  // shape, and the real pictures arrive with the rest of the book.
  placeholderFigures(built.blocks);
  return {
    id: `${slugify(built.title)}-${Math.random().toString(36).slice(2, 7)}`,
    title: built.title,
    source: `${job.name}${job.total > PDF_MAX_PAGES ? `, first ${PDF_MAX_PAGES} pages` : ""}`,
    blocks: built.blocks,
    origin: "file",
    addedAt: Date.now(),
    ...(built.notes ? { notes: built.notes } : {}),
    importState: partial(p1, job.pages),
  };
}

/**
 * The whole book from a read PDF: scans by vision, assembly, figure captures, the rules' formatting. A one-pass
 * import runs it on the main thread; the background half of a progressive one (`background`) assembles in the
 * builder worker, so scrolling and read-aloud keep going. Either way the book is the same.
 */
export async function finishBook(
  job: PdfJob,
  onProgress: PdfProgress | undefined,
  opts: { bypassCache?: boolean },
  background = false
): Promise<Article> {
  const { lp, bytes, pages } = job;
  const byPage = await Promise.race([job.all, job.gone.then(() => null)]);
  if (!byPage) throw new PdfError("Import stopped.");
  if (!byPage.size) throw failed("no pages");

  const { unreadable, hard } = analyse(byPage);

  // Only escalate purely/mostly scanned short PDFs directly to vision OCR; appendix scans inside
  // long books render safely as cropped page images marked aside (skipped by TTS).
  const vision = new Map<number, Block[]>();
  const shouldOcrScans = wouldOcr(pages, unreadable.length);

  if (shouldOcrScans) {
    try {
      await readByVision(lp, bytes, unreadable, vision, (p, l) => onProgress?.(0.62 + p * 0.14, l));
    } catch (e) {
      const textPages = [...byPage.keys()].filter(
        (p) => !unreadable.includes(p) && (byPage.get(p)?.blocks.length ?? 0) > 0
      ).length;
      if (textPages < Math.max(1, pages / 2)) throw e;
    }
  }

  onProgress?.(0.76, "Formatting structure & detecting tables");
  await new Promise((r) => setTimeout(r));
  const built = await buildOff(job, { pages, hard, vision }, background);

  // Pass 3: Render and crop tables, charts, vector diagrams, and scanned pages into size-capped JPEGs.
  await materializeCrops(lp, bytes, built.blocks, byPage, (p, l) => onProgress?.(0.78 + p * 0.12, l), job.idle);

  if (!built.blocks.length) {
    throw new PdfError(
      unreadable.length
        ? "Could not read the pages of this PDF. Try again in a moment."
        : "There was no readable text in this PDF."
    );
  }

  // Pass 4: the rules' reading is the book now; their uncertain calls go to a model later, in the background.
  onProgress?.(0.95, "Finishing");
  const formatted = await formatNow(
    {
      id: `${slugify(built.title)}-${Math.random().toString(36).slice(2, 7)}`,
      title: built.title,
      source: `${job.name}${job.total > PDF_MAX_PAGES ? `, first ${PDF_MAX_PAGES} pages` : ""}`,
      blocks: built.blocks,
      origin: "file",
      addedAt: Date.now(),
      ...(built.upgrade.length ? { upgrade: built.upgrade } : {}),
      ...(built.notes ? { notes: built.notes } : {}),
    },
    { cases: built.cases, overallConfidence: built.overallConfidence, bypassCache: opts.bypassCache }
  );

  onProgress?.(1, "Ready");
  return formatted;
}

/** buildBook where it should run: in the builder worker for a background import (falling back to the main thread), else here. */
async function buildOff(job: PdfJob, a: { pages: number; hard: number[]; vision: Map<number, Block[]> }, background: boolean): Promise<Built> {
  const b = job.builder;
  if (background && b) {
    try {
      return await new Promise<Built>((resolve, reject) => {
        // The book comes back in slices, one message each, so no one message is a long task to unpack here.
        const blocks: Block[] = [];
        b.onmessage = (e: MessageEvent<{ blocks?: Block[]; built?: Built; error?: string }>) => {
          if (e.data.blocks) blocks.push(...e.data.blocks);
          else if (e.data.built) resolve({ ...e.data.built, blocks });
          else reject(new Error(e.data.error));
        };
        b.onerror = (e) => reject(new Error(e.message));
        b.postMessage({ build: { pages: a.pages, hard: a.hard, vision: [...a.vision], fileName: job.name } });
      });
    } catch {
      // The worker failed: do it here, below.
    }
  }
  return buildBook({ byPage: job.byPage, pages: a.pages, hard: a.hard, vision: a.vision, fileName: job.name });
}

/** Workers to read a PDF with: one per spare core, fewer for big files (each holds its own copy). */
function workerCount(size: number): number {
  if (typeof Worker === "undefined") return 0;
  const cores = (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 4;
  return Math.max(1, Math.min(cores - 1, 6, Math.floor(300_000_000 / Math.max(1, size))));
}

/**
 * Every page of the PDF, read in 25-page windows by a few workers at once; each worker takes the next window when
 * it finishes one, the windows of the first pages first (lib/progressive.ts). A window a worker could not read is
 * read here instead (at once for the first pages, since the book waits on them). Workers that finish are not
 * terminated: they go into `idle` for the figure captures, and `release` ends them.
 */
function readPages(job: PdfJob) {
  const { lp, bytes, pages, byPage } = job;
  const { first, order } = schedule(pages);
  const queue = [...order];
  const leftover: [number, number][] = [];
  const mainJobs: Promise<void>[] = [];
  let waitingFirst = new Set(first.map(([a]) => a));
  let firstDone = () => {};
  job.first = new Promise<void>((r) => (firstDone = r));
  if (!waitingFirst.size) firstDone();
  const settle = (chunk: [number, number]) => {
    waitingFirst.delete(chunk[0]);
    if (!waitingFirst.size) firstDone();
  };
  const take = (got: [number, PageData][], chunk: [number, number]) => {
    for (const [p, pd] of got) byPage.set(p, pd);
    job.builder?.postMessage({ pages: got });
    for (const l of job.listeners) l(byPage.size);
    settle(chunk);
  };
  const here = async (chunk: [number, number]) => {
    try {
      take(await parseChunk(lp, bytes, chunk), chunk);
    } catch (e) {
      settle(chunk);
      if (!byPage.size && chunk[0] === 1) throw failed(e);
    }
  };

  job.all = (async () => {
    try {
      const n = pages > CHUNK ? Math.min(workerCount(bytes.length), queue.length) : 0;
      if (n > 0) {
        await Promise.all(
          Array.from({ length: n }, () => {
            let w: Worker;
            try {
              w = new Worker(new URL("./pdf-parse-worker.ts", import.meta.url), { type: "module" });
            } catch {
              return Promise.resolve();
            }
            job.live.push(w);
            w.postMessage({ bytes, wasm: WASM });
            return new Promise<void>((done) => {
              let current: [number, number] | undefined;
              const next = () => {
                current = queue.shift();
                if (current) w.postMessage({ chunk: current });
                else {
                  job.idle.push(w);
                  done();
                }
              };
              const retry = (chunk: [number, number]) => {
                if (chunk[0] <= PHASE1_PAGES) mainJobs.push(here(chunk));
                else leftover.push(chunk);
              };
              w.onmessage = (e: MessageEvent<{ chunk: [number, number]; pages?: [number, PageData][]; error?: string }>) => {
                if (e.data.pages) take(e.data.pages, e.data.chunk);
                else retry(e.data.chunk);
                next();
              };
              w.onerror = () => {
                if (current) retry(current);
                w.terminate();
                done();
              };
              next();
            });
          })
        );
      }
      await Promise.all(mainJobs);
      // No workers, or windows they left: read here.
      for (const chunk of [...leftover, ...queue.splice(0)]) await here(chunk);
      return byPage;
    } finally {
      waitingFirst = new Set();
      firstDone();
    }
  })();
}

/** A figure that has not been captured yet: an empty box of its aspect ratio saying so (and still skipped by read-aloud, which does not read figures). */
function placeholderFigures(blocks: Block[]) {
  for (const b of blocks) {
    const cb = b.type === "figure" ? b.cropBox : undefined;
    if (!cb) continue;
    delete b.cropBox;
    const w = 860;
    const h = Math.round(Math.min(1100, Math.max(60, (w * cb.height) / Math.max(1, cb.width))));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#8a8a8a" fill-opacity=".12"/><text x="50%" y="50%" fill="#8a8a8a" font-family="sans-serif" font-size="22" text-anchor="middle" dominant-baseline="middle">Loading figure…</text></svg>`;
    b.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }
}

/** Let the page paint and scroll between slices of work (only when the last slice was long). */
let lastYield = 0;
async function breathe() {
  const now = performance.now();
  if (now - lastYield < 25) return;
  await new Promise((r) => setTimeout(r));
  lastYield = performance.now();
}

/** Render pages containing cropBox visuals and crop crisp, sync-friendly JPEG images. */
async function materializeCrops(
  lp: LP,
  bytes: Uint8Array,
  blocks: Block[],
  byPage: Map<number, PageData>,
  onProgress?: PdfProgress,
  workers: Worker[] = []
) {
  const byCropPage = new Map<number, Block[]>();
  for (const b of blocks) {
    if (b.type === "figure" && b.cropBox && b.page) {
      const list = byCropPage.get(b.page) ?? [];
      list.push(b);
      byCropPage.set(b.page, list);
    }
  }
  const pageList = [...byCropPage.keys()].sort((a, b) => a - b);
  if (!pageList.length) return;

  const totalCrops = blocks.filter((b) => b.cropBox).length;
  let totalChars = 0;
  let donePages = 0;

  const dpi = totalCrops > 35 ? 115 : 135;
  const groups: number[][] = [];
  for (let i = 0; i < pageList.length; i += CROP_BATCH) groups.push(pageList.slice(i, i + CROP_BATCH));

  // Screenshots are rendered ahead on the workers; the crops below are made strictly in page order
  // (the character budget depends on it), and only a few groups are held ahead so memory stays small.
  const pool = new ShotPool(workers);
  const ahead = Math.max(1, workers.length) * 2;
  const pending = new Map<number, Promise<PageShot[] | null>>();
  const start = (j: number) => {
    if (j < groups.length && !pending.has(j)) pending.set(j, pool.run(groups[j], dpi));
  };

  for (let gi = 0; gi < groups.length; gi++) {
    const group = groups[gi];
    onProgress?.(donePages / pageList.length, `Capturing tables & figures (${donePages}/${pageList.length})`);
    for (let j = gi; j < gi + ahead; j++) start(j);
    let shots = await pending.get(gi)!;
    pending.delete(gi);
    if (!shots) {
      // No worker, or this one failed: take the screenshots here.
      try {
        shots = await screenshotPages(lp, bytes, group, dpi);
      } catch {
        shots = [];
      }
    }

    for (const s of shots) {
      const targets = byCropPage.get(s.pageNum);
      if (!targets?.length) continue;
      let bmp: ImageBitmap | null = null;
      try {
        bmp = await createImageBitmap(new Blob([s.png as BlobPart], { type: "image/png" }));
        const pd = byPage.get(s.pageNum);
        const pageW = pd?.width || 612;
        const pageH = pd?.height || 792;
        const scaleX = bmp.width / pageW;
        const scaleY = bmp.height / pageH;

        for (const blk of targets) {
          const cb = blk.cropBox;
          if (!cb) continue;
          delete blk.cropBox;
          if (totalChars >= MAX_TOTAL_CROP_CHARS && blk.figureKind !== "table" && blk.figureKind !== "scan") {
            continue;
          }
          const nearBudget = totalChars > MAX_TOTAL_CROP_CHARS * 0.72;
          const maxWidth = nearBudget ? 580 : totalCrops > 35 ? 680 : 860;
          const quality = nearBudget ? 0.58 : totalCrops > 35 ? 0.65 : 0.75;
          const src = await canvasRegionToJpegDataUrl(
            bmp,
            {
              x: cb.x * scaleX,
              y: cb.y * scaleY,
              width: cb.width * scaleX,
              height: cb.height * scaleY,
            },
            { maxWidth, quality }
          );
          blk.src = src;
          totalChars += src.length;
          await breathe();
        }
      } catch {
        for (const blk of targets) delete blk.cropBox;
      } finally {
        bmp?.close();
      }
    }
    donePages += group.length;
  }
  onProgress?.(1, `Captured figures`);
}

/** Hands screenshot jobs to idle workers first-come first-served; a job nobody can do resolves null. */
class ShotPool {
  private live: Set<Worker>;
  private free: Worker[];
  private jobs: { pages: number[]; dpi: number; resolve: (s: PageShot[] | null) => void }[] = [];

  constructor(workers: Worker[]) {
    this.live = new Set(workers);
    this.free = [...workers];
  }

  run(pages: number[], dpi: number): Promise<PageShot[] | null> {
    return new Promise((resolve) => {
      if (!this.live.size) return resolve(null);
      this.jobs.push({ pages, dpi, resolve });
      this.pump();
    });
  }

  private pump() {
    while (this.free.length && this.jobs.length) {
      const w = this.free.pop()!;
      const job = this.jobs.shift()!;
      w.onmessage = (e: MessageEvent<{ shots?: PageShot[]; error?: string }>) => {
        job.resolve(e.data.shots ?? null);
        this.free.push(w);
        this.pump();
      };
      w.onerror = () => {
        job.resolve(null);
        this.drop(w);
      };
      w.postMessage({ shots: job.pages, dpi: job.dpi });
    }
  }

  private drop(w: Worker) {
    w.terminate();
    this.live.delete(w);
    this.free = this.free.filter((x) => x !== w);
    if (!this.live.size) for (const j of this.jobs.splice(0)) j.resolve(null);
  }
}

/** Pages of a PDF rendered as JPEG data URLs, the way the vision model reads them. */
export async function renderPages(
  bytes: Uint8Array,
  pageNums: number[]
): Promise<{ pageNum: number; image: string }[]> {
  const lp = await liteparse();
  const shooter = new lp.LiteParse({
    ocrEnabled: false,
    outputFormat: "json",
    imageMode: "off",
    quiet: true,
    extractScreenshots: true,
    targetPages: pageNums.join(","),
    dpi: 120,
  });
  try {
    const shots = (await shooter.parse(bytes)).screenshots;
    return await Promise.all(shots.map(async (s) => ({ pageNum: s.pageNum, image: await pageImage(new Uint8Array(s.imageBytes)) })));
  } finally {
    shooter.free();
  }
}

async function pageImage(png: Uint8Array): Promise<string> {
  const bmp = await createImageBitmap(new Blob([png as BlobPart], { type: "image/png" }));
  const k = Math.min(1, VISION_PX / Math.max(bmp.width, bmp.height));
  const canvas = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
  return await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function readByVision(
  lp: LP,
  bytes: Uint8Array,
  pageNums: number[],
  into: Map<number, Block[]>,
  onProgress?: PdfProgress
) {
  // On the reader's own key every page is one of today's requests: say so before starting a book that can't be finished.
  const left = await allowance(true);
  if (left && pageNums.length > usable(left)) {
    const pages = pageNums.length === 1 ? "1 scanned page" : `${pageNums.length} scanned pages`;
    throw new PdfError(`This has ${pages} to read, one free AI request each, and ${usable(left)} are left for that today. They come back at ${resetTime(left.resetAt)}.`);
  }
  let done = 0;
  let stop: PdfError | null = null;
  const label = () =>
    `Reading ${pageNums.length === 1 ? "a scanned page" : `scanned pages, ${done} of ${pageNums.length}`}`;
  onProgress?.(0, label());

  for (let i = 0; i < pageNums.length && !stop; i += VISION_AT_ONCE) {
    const group = pageNums.slice(i, i + VISION_AT_ONCE);
    const shooter = new lp.LiteParse({
      ocrEnabled: false,
      outputFormat: "json",
      imageMode: "off",
      quiet: true,
      extractScreenshots: true,
      targetPages: group.join(","),
      dpi: 120,
    });
    let shots: { pageNum: number; imageBytes: number[] }[] = [];
    try {
      shots = (await shooter.parse(bytes)).screenshots;
    } catch {}
    shooter.free();

    await Promise.all(
      shots.map(async (s) => {
        try {
          if (stop) return;
          if (!(await take())) {
            stop = new PdfError(`Today's free AI requests are used up. They come back at ${resetTime()}.`);
            return;
          }
          const res = await api("/api/pdf-page", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ image: await pageImage(new Uint8Array(s.imageBytes)) }),
          });
          const j = (await res.json()) as { markdown?: string; error?: string; code?: string };
          if (j.markdown) into.set(s.pageNum, markdownBlocks(htmlTablesToMarkdown(j.markdown)));
          else if (j.code === "daily") {
            spent();
            stop = new PdfError(j.error ?? "Today's free AI requests are used up.");
          } else if (j.code === "need_key" || j.code === "bad_key") stop = new PdfError(j.error ?? "Sign in to read scanned pages.");
        } catch {}
        done++;
        onProgress?.(done / pageNums.length, label());
      })
    );
  }
  if (stop && !into.size) throw stop;
}

export function htmlTablesToMarkdown(md: string): string {
  return md.replace(/<table[\s\S]*?<\/table>/gi, (html) => {
    const table = new DOMParser().parseFromString(html, "text/html").querySelector("table");
    if (!table) return html;
    const rows = Array.from(table.querySelectorAll("tr")).map((tr) =>
      Array.from(tr.querySelectorAll("th, td")).flatMap((cell) => {
        const text = (cell.textContent ?? "").replace(/\s+/g, " ").trim().replace(/\|/g, "\\|");
        return Array<string>(Math.max(1, Number(cell.getAttribute("colspan")) || 1)).fill(text);
      })
    );
    const width = Math.max(0, ...rows.map((r) => r.length));
    if (!width) return "";
    const line = (r: string[]) => `| ${[...r, ...Array<string>(width - r.length).fill("")].join(" | ")} |`;
    return `\n\n${[line(rows[0]), line(Array<string>(width).fill("---")), ...rows.slice(1).map(line)].join("\n")}\n\n`;
  });
}

