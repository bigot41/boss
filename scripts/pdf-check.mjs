// Runs the real PDF reader (LiteParse WASM + lib/pdf-assemble.ts) in node and compares its text with PyMuPDF's.
//   node scripts/pdf-check.mjs book.pdf [--from 93 --to 102] [--pages 1197] [--save out.json]
// Needs Node 24 (runs .ts directly) and Python with pymupdf (PYTHON env var, default: python).
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--") && /\.pdf$/i.test(a));
const opt = (k, d) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
if (!file) throw new Error("usage: node scripts/pdf-check.mjs book.pdf [--from N --to N] [--pages N] [--save out.json]");
const from = +opt("from", 0);
const to = +opt("to", 0);
const maxPages = +opt("pages", 2000);

// Extensionless imports inside lib/*.ts, as the bundler resolves them.
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (e) {
      if (/^\.\.?\//.test(spec) && !path.extname(spec)) return next(spec + ".ts", ctx);
      throw e;
    }
  },
});
const lp = await import(pathToFileURL(path.join(root, "node_modules/@llamaindex/liteparse-wasm/pkg/liteparse_wasm.js")).href);
const { assemble } = await import(pathToFileURL(path.join(root, "lib/pdf-assemble.ts")).href);
await lp.default({ module_or_path: fs.readFileSync(path.join(root, "public/liteparse-2.15.1.wasm")) });

const bytes = new Uint8Array(fs.readFileSync(file));
const t0 = Date.now();
const parser = new lp.LiteParse({ ocrEnabled: false, outputFormat: "json", extractBlocks: true, imageMode: "off", quiet: true, maxPages });
const session = await parser.openBatchSession(bytes, 25);
const pages = Math.min(session.totalPages, maxPages);
const byPage = new Map();
for (let b = await session.nextBatch(); b; b = await session.nextBatch()) {
  for (const pg of b.result.pages) byPage.set(pg.pageNum, { blocks: pg.blocks ?? [], items: (pg.textItems ?? []).map((i) => ({ text: i.text, x: i.x, y: i.y, width: i.width, ...(args.includes("--nosize") ? {} : { size: i.fontSize, height: i.height }) })) });
}
session.free();
parser.free();
const { title, blocks, notes } = assemble({ byPage, pages, hard: [] });
console.log(`parsed ${pages} pages in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${blocks.length} blocks, title ${JSON.stringify(title)}`);
const btext = (b) => (b.type === "table" ? b.rows.flat().join(" ") : b.runs.map((r) => (r.fn !== undefined ? ` ${r.label} ` : r.text)).join(""));
if (opt("save", "")) fs.writeFileSync(opt("save"), JSON.stringify({ title, blocks, notes }));

// Notes: markers are empty runs, so the word comparison below puts their labels back where they stood, and the
// footnotes that left the flow at the end (where this book sets them).
const markers = blocks.flatMap((b, i) => b.runs.filter((r) => r.fn !== undefined).map((r) => ({ ...r, b: i, page: b.page })));
const chap = new Map();
let cur = "-";
blocks.forEach((b, i) => {
  const t = b.runs.map((r) => r.text).join("").trim();
  if (!b.aside && (b.type === "h2" || b.type === "h3") && /^[IVXLC]{1,8}$/.test(t)) cur = t;
  for (const r of b.runs) if (r.fn) chap.set(cur, (chap.get(cur) ?? 0) + 1);
});
const perChapter = (k) => `${k}: ${chap.get(k) ?? 0} linked markers, ${Object.keys(notes).filter((n) => n.startsWith(`c${{ I: 1, VIII: 8 }[k]}-`)).length} notes`;
console.log(`notes: ${markers.length} linked markers, ${Object.keys(notes).length} notes (${Object.keys(notes).filter((k) => k[0] === "c").length} endnotes, ${Object.keys(notes).filter((k) => k[0] === "f").length} page footnotes), ${blocks.filter((b) => b.aside).length} aside blocks`);
console.log(`  ${perChapter("I")}; ${perChapter("VIII")}`);
for (const [k, n] of Object.entries(notes)) if (k[0] === "f") console.log(`  footnote ${k} "${n.label}": ${n.runs.map((r) => r.text).join("").slice(0, 70)}`);
const lone = markers.filter((m) => !notes[m.fn]);
console.log(`  markers without a note: ${lone.length}; notes without a marker: ${Object.keys(notes).filter((k) => !markers.some((m) => m.fn === k)).length}`);
if (opt("notes", "")) {
  const [a, b] = opt("notes").split("-").map(Number);
  markers.filter((m) => m.page >= a && m.page <= (b || a)).forEach((m) => console.log(`  p${m.page} [${m.label}] ${blocks[m.b].runs.map((r) => (r === m ? `<<${m.label}>>` : r.text)).join("").slice(0, 400)}\n      -> ${notes[m.fn]?.runs.map((r) => r.text).join("").slice(0, 80)}`));
}

// Reference text.
const refFile = path.join(path.dirname(path.resolve(file)), `.ref-${path.basename(file)}.${pages}.json`);
if (!fs.existsSync(refFile))
  execFileSync(process.env.PYTHON || "python", ["-I", path.join(root, "scripts/pdf-ref.py"), file, refFile, String(pages)], { stdio: "inherit" });
const ref = JSON.parse(fs.readFileSync(refFile, "utf8")).pages;

const norm = (s) => s.normalize("NFKC").toLowerCase();
const words = (s) => norm(s).match(/\p{L}+|\p{N}+/gu) ?? [];
const R = [];
const Rp = [];
ref.forEach((t, i) => words(t).forEach((w) => (R.push(w), Rp.push(i + 1))));
const O = [];
const Op = [];
blocks.forEach((b, bi) => words(btext(b)).forEach((w) => (O.push(w), Op.push(b.page ?? 0))));
for (const [k, n] of Object.entries(notes)) if (k[0] === "f") words(n.runs.map((r) => r.text).join("")).forEach((w) => (words(`${n.label}`).length || 1, O.push(w), Op.push(pages)));

// Greedy alignment: on a mismatch, the smallest skip (in either text, or both) after which 6 words agree again.
const K = 6;
const agree = (i, j) => {
  for (let k = 0; k < K; k++) if (O[i + k] !== R[j + k] || O[i + k] === undefined) return false;
  return true;
};
const events = [];
let i = 0;
let j = 0;
while (i < O.length && j < R.length) {
  if (O[i] === R[j]) {
    i++;
    j++;
    continue;
  }
  let found = null;
  for (let d = 1; d <= 3000 && !found; d++) {
    if (j + d < R.length && agree(i, j + d)) found = { miss: d, extra: 0 };
    else if (i + d < O.length && agree(i + d, j)) found = { miss: 0, extra: d };
    else
      for (let s = 1; s <= Math.min(d, 8) && !found; s++) if (j + d < R.length && i + s < O.length && agree(i + s, j + d)) found = { miss: d, extra: s };
  }
  if (!found) found = { miss: Math.min(20, R.length - j), extra: Math.min(20, O.length - i) };
  events.push({ page: Rp[j], opage: Op[i], missing: R.slice(j, j + found.miss), extra: O.slice(i, i + found.extra), at: i, before: O.slice(Math.max(0, i - 6), i).join(" "), after: R.slice(j + found.miss, j + found.miss + 6).join(" ") });
  j += found.miss;
  i += found.extra;
}
if (j < R.length) events.push({ page: Rp[j], opage: 0, missing: R.slice(j), extra: [], at: i });
if (i < O.length) events.push({ page: 0, opage: Op[i], missing: [], extra: O.slice(i), at: i });

// A "moved" run is missing in one place and extra in another with the same words.
const extraText = new Map();
for (const e of events) if (e.extra.length >= 3) extraText.set(e.extra.join(" "), e);
const tally = { missing: 0, extra: 0, moved: 0, substituted: 0 };
for (const e of events) {
  const key = e.missing.join(" ");
  const twin = e.missing.length >= 3 && [...extraText.keys()].find((k) => k === key || k.includes(key) || key.includes(k));
  if (twin) {
    e.kind = "moved";
    tally.moved += e.missing.length;
  } else if (e.missing.length && e.extra.length) {
    e.kind = "changed";
    tally.substituted += Math.max(e.missing.length, e.extra.length);
  } else if (e.missing.length) {
    e.kind = "missing";
    tally.missing += e.missing.length;
  } else {
    e.kind = "extra";
    tally.extra += e.extra.length;
  }
}
const show = (e) => `  p${e.page || e.opage} ${e.kind}: ref[${e.missing.slice(0, 14).join(" ")}${e.missing.length > 14 ? ` ...(${e.missing.length})` : ""}] ours[${e.extra.slice(0, 14).join(" ")}${e.extra.length > 14 ? ` ...(${e.extra.length})` : ""}]`;

if (from) {
  console.log(`\n== pages ${from}-${to || from}: differences ==`);
  const inRange = events.filter((e) => (e.page || e.opage) >= from && (e.page || e.opage) <= (to || from));
  inRange.forEach((e) => console.log(show(e)));
  console.log(`(${inRange.length} differing places; ref words ${R.filter((_, k) => Rp[k] >= from && Rp[k] <= (to || from)).length})`);
  console.log(`\n== paragraph boundaries, pages ${from}-${to || from} ==`);
  blocks.forEach((b, k) => {
    if (b.page < from || b.page > (to || from)) return;
    const t = btext(b).replace(/\s+/g, " ");
    console.log(`#${k + 1} p${b.page} ${b.type} ${t.length}ch  ${t.slice(0, 55)}${t.length > 100 ? ` ... ${t.slice(-45)}` : t.length > 55 ? t.slice(55) : ""}`);
  });
}
console.log(`\n== whole book (${pages} pages, ${R.length} ref words, ${O.length} ours) ==`);
console.log(`differing places: ${events.length}; missing words ${tally.missing}, extra words ${tally.extra}, moved words ${tally.moved}, changed words ${tally.substituted}`);
const top = {};
for (const e of events) {
  const k = e.kind === "changed" ? `${e.missing.join(" ").slice(0, 28)} -> ${e.extra.join(" ").slice(0, 28)}` : `${e.kind}: ${(e.missing.length ? e.missing : e.extra).join(" ").slice(0, 40)}`;
  top[k] = (top[k] ?? 0) + 1;
}
console.log("most common differences:");
Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 15).forEach(([k, n]) => console.log(`  ${n}x ${k}`));
if (opt("events", "")) fs.writeFileSync(opt("events"), JSON.stringify(events, null, 1));
