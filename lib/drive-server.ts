/**
 * Local add-on: Google Drive for read-aloud audio. The owner connects once; the
 * refresh token stays in the database, and devices get short-lived access tokens
 * to read and write the files Gloss created (drive.file scope: nothing else).
 */

import { auth } from "@clerk/nextjs/server";
import { db } from "./db";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

/** The signed-in owner's id, or null. With GLOSS_OWNER_IDS unset (local dev), any signed-in reader. */
export async function owner(): Promise<string | null> {
  let userId: string | null = null;
  try {
    userId = (await auth()).userId;
  } catch {}
  if (!userId) return null;
  const owners = (process.env.GLOSS_OWNER_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return owners.length && !owners.includes(userId) ? null : userId;
}

export const redirectUri = (req: Request) => `${new URL(req.url).origin}/api/drive/callback`;

let ready: Promise<unknown> | null = null;
function table() {
  return (ready ??= db().query(
    "create table if not exists drive_tokens (user_id text primary key, refresh_token text not null, folder_id text, updated_at timestamptz not null default now())",
  ));
}

export async function saveRefresh(userId: string, refresh: string) {
  await table();
  await db().query(
    "insert into drive_tokens (user_id, refresh_token) values ($1, $2) on conflict (user_id) do update set refresh_token = excluded.refresh_token, updated_at = now()",
    [userId, refresh],
  );
}

export async function readDrive(userId: string): Promise<{ refresh: string; folder: string | null } | null> {
  await table();
  const rows = (await db().query("select refresh_token, folder_id from drive_tokens where user_id = $1", [userId])) as { refresh_token: string; folder_id: string | null }[];
  return rows[0] ? { refresh: rows[0].refresh_token, folder: rows[0].folder_id } : null;
}

export async function saveFolder(userId: string, folder: string) {
  await db().query("update drive_tokens set folder_id = $2, updated_at = now() where user_id = $1", [userId, folder]);
}

export async function forget(userId: string) {
  await table();
  await db().query("delete from drive_tokens where user_id = $1", [userId]);
}

export async function exchange(body: Record<string, string>): Promise<{ access_token?: string; refresh_token?: string; expires_in?: number; error?: string }> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID ?? "", client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "", ...body }),
  });
  return res.json();
}

/** The "Gloss" folder at the top of the owner's Drive, made on first use. */
export async function ensureFolder(token: string): Promise<string> {
  const q = encodeURIComponent("name = 'Gloss' and mimeType = 'application/vnd.google-apps.folder' and trashed = false and 'root' in parents");
  const res = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error("Could not read Drive.");
  const found = (await res.json()) as { files?: { id: string }[] };
  if (found.files?.[0]) return found.files[0].id;
  const made = (await fetch("https://www.googleapis.com/drive/v3/files?fields=id", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Gloss", mimeType: "application/vnd.google-apps.folder" }),
  }).then((r) => r.json())) as { id?: string };
  if (!made.id) throw new Error("Could not make the Gloss folder in Drive.");
  return made.id;
}
