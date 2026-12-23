import { cookies } from "next/headers";
import { ensureFolder, exchange, owner, redirectUri, saveFolder, saveRefresh } from "@/lib/drive-server";

/** Local add-on: Google sends the reader back here after they allow Drive. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const back = (msg: string) => Response.redirect(`${url.origin}/library?drive=${msg}`, 302);
  const jar = await cookies();
  const state = jar.get("gloss_drive_state")?.value;
  jar.delete({ name: "gloss_drive_state", path: "/api/drive" });
  const userId = await owner();
  if (!userId) return back("signin");
  if (!state || state !== url.searchParams.get("state")) return back("expired");
  const code = url.searchParams.get("code");
  if (!code) return back("denied");
  const t = await exchange({ code, grant_type: "authorization_code", redirect_uri: redirectUri(req) });
  if (!t.refresh_token) return back("failed");
  await saveRefresh(userId, t.refresh_token);
  // The Gloss folder, made once here so two devices never make one each.
  if (t.access_token) await ensureFolder(t.access_token).then((f) => saveFolder(userId, f)).catch(() => {});
  return back("connected");
}
