import { ensureFolder, exchange, forget, owner, readDrive, saveFolder } from "@/lib/drive-server";

export const runtime = "nodejs";

/**
 * Local add-on: a short-lived Drive access token for this device, plus the Gloss folder.
 * When there is none, `why` says so: signed out, never connected, expired at Google, or something failed.
 */
export async function GET(req: Request) {
  const no = (why: "signin" | "off" | "expired" | "failed") => Response.json({ connected: false, why }, { headers: { "Cache-Control": "no-store" } });
  const userId = await owner();
  // Signed out is a normal state here, not an error (it kept a 401 in every phone's console).
  if (!userId) return no("signin");
  try {
    const d = await readDrive(userId);
    if (!d) return no("off");
    const t = await exchange({ refresh_token: d.refresh, grant_type: "refresh_token" });
    // Revoked or expired at Google: the old token is kept, so the app can say "reconnect" and not "never connected".
    if (!t.access_token) return no(t.error === "invalid_grant" ? "expired" : "failed");
    let folder = d.folder;
    if (!folder || new URL(req.url).searchParams.get("folder") === "new") {
      folder = await ensureFolder(t.access_token);
      await saveFolder(userId, folder);
    }
    return Response.json({ connected: true, token: t.access_token, expiresIn: t.expires_in ?? 3600, folder }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("drive token", err);
    return no("failed");
  }
}

/** Disconnect: forget the token here and revoke it at Google. */
export async function DELETE() {
  const userId = await owner();
  if (!userId) return new Response(null, { status: 401 });
  const d = await readDrive(userId).catch(() => null);
  if (d) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(d.refresh)}`, { method: "POST" }).catch(() => {});
  await forget(userId);
  return new Response(null, { status: 204 });
}
