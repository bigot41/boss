#!/usr/bin/env node
/**
 * Exports a book's exact spoken passages (with Gloss's FNV-1a clip keys and word tokens)
 * and/or a fresh Google Drive access token from Neon Postgres for scripts/sync-audiobook.py.
 *
 * Usage:
 *   node --env-file-if-exists=.env.local scripts/gloss-export.mjs --list
 *   node --env-file-if-exists=.env.local scripts/gloss-export.mjs --book "Monte Cristo" --out manifest.json
 *   node --env-file-if-exists=.env.local scripts/gloss-export.mjs --token
 */
import fs from "node:fs";
import { neon } from "@neondatabase/serverless";

const TTS_MAX_CHARS = 1200;
const VOICE_KEY = "audiobook:own";
const SPOKEN = new Set(["p", "h2", "h3", "quote", "li", "note"]);

function hash(s) {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

const clipKey = (book, voice, text) => `${book}|${voice}|${hash(text)}`;

function chunks(text, max = TTS_MAX_CHARS) {
  const sentences = text.match(/[^.!?]+[.!?]+["'”’)\]]*\s*|[^.!?]+$/g) ?? [text];
  const out = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && (cur + s).length > max) {
      out.push(cur.trim());
      cur = "";
    }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.flatMap((c) => (c.length > max ? (c.match(new RegExp(`[\\s\\S]{1,${max}}`, "g")) ?? []) : [c]));
}

function tokens(text) {
  const out = [];
  for (const m of text.matchAll(/\S+/g)) {
    if (/[\p{L}\p{N}]/u.test(m[0])) out.push(m[0]);
  }
  return out;
}

const blockText = (b) => (b.runs ?? []).map((r) => r.text ?? "").join("");

async function getDriveToken(sql) {
  const rows = await sql`select user_id, refresh_token, folder_id from drive_tokens order by updated_at desc limit 1`;
  if (!rows[0]) throw new Error("Google Drive is not connected in Gloss yet. Connect it from the voice menu first.");
  const { refresh_token, folder_id } = rows[0];
  if (!folder_id) throw new Error("Gloss Drive folder_id not initialized yet. Open Gloss once while connected to Drive.");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID ?? "",
      client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      refresh_token,
      grant_type: "refresh_token",
    }),
  });
  const j = await res.json();
  if (!j.access_token) throw new Error(`Google OAuth failed: ${JSON.stringify(j)}`);
  return { token: j.access_token, folder: folder_id, expiresIn: j.expires_in ?? 3600 };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--list") out.list = true;
    else if (a === "--token") out.token = true;
    else if (a === "--book") out.book = argv[++i];
    else if (a === "--out") out.out = argv[++i];
  }
  return out;
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is missing in .env.local");
  const args = parseArgs(process.argv.slice(2));
  const sql = neon(process.env.DATABASE_URL);

  if (args.token) {
    const t = await getDriveToken(sql);
    process.stdout.write(JSON.stringify(t));
    return;
  }

  if (args.list) {
    const rows = await sql`
      select id, data->>'title' as title, data->>'author' as author,
             jsonb_array_length(doc->'blocks') as blocks, updated_at
      from articles
      where deleted = false and doc is not null
      order by updated_at desc
    `;
    for (const r of rows) {
      console.log(`${r.id}\t${r.blocks} blocks\t${r.title ?? "(untitled)"}${r.author ? ` — ${r.author}` : ""}`);
    }
    return;
  }

  if (!args.book) {
    console.error("Pass --list, --token, or --book <title-or-id> [--out manifest.json]");
    process.exit(1);
  }

  const rows = await sql`
    select id, data, doc
    from articles
    where deleted = false and doc is not null
    order by updated_at desc
  `;
  const q = args.book.toLowerCase();
  const match =
    rows.find((r) => r.id === args.book) ??
    rows.find((r) => String(r.data?.title ?? r.doc?.title ?? "").toLowerCase() === q) ??
    rows.find((r) => String(r.data?.title ?? r.doc?.title ?? "").toLowerCase().includes(q));
  if (!match) {
    console.error(`No book matching "${args.book}". Run with --list to see available books.`);
    process.exit(1);
  }

  const doc = match.doc;
  const clips = [];
  for (const b of doc.blocks ?? []) {
    if (!SPOKEN.has(b.type) || b.aside) continue;
    const t = blockText(b).trim();
    if (!t) continue;
    for (const c of chunks(t, TTS_MAX_CHARS)) {
      const toks = tokens(c);
      if (!toks.length) continue;
      clips.push({
        index: clips.length,
        block: b.id,
        type: b.type,
        key: clipKey(match.id, VOICE_KEY, c),
        text: c,
        tokens: toks,
      });
    }
  }

  const manifest = {
    bookId: match.id,
    title: doc.title ?? match.data?.title ?? match.id,
    author: doc.author ?? match.data?.author ?? "",
    voiceKey: VOICE_KEY,
    clipCount: clips.length,
    wordCount: clips.reduce((s, c) => s + c.tokens.length, 0),
    clips,
  };

  const json = JSON.stringify(manifest);
  if (args.out) {
    fs.writeFileSync(args.out, json, "utf8");
    console.error(`Exported "${manifest.title}" (${manifest.clipCount} clips, ${manifest.wordCount} words) -> ${args.out}`);
  } else {
    process.stdout.write(json);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
