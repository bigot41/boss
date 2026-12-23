import { cookies } from "next/headers";
import { DRIVE_SCOPE, owner, redirectUri } from "@/lib/drive-server";

/** Local add-on: start connecting Google Drive (owner only). */
export async function GET(req: Request) {
  if (!(await owner())) return new Response("Sign in as the owner first.", { status: 401 });
  if (!process.env.GOOGLE_CLIENT_ID) return new Response("Google Drive isn't set up on this server.", { status: 500 });
  const state = crypto.randomUUID();
  (await cookies()).set("gloss_drive_state", state, { httpOnly: true, secure: new URL(req.url).protocol === "https:", sameSite: "lax", maxAge: 600, path: "/api/drive" });
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.search = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(req),
    response_type: "code",
    scope: DRIVE_SCOPE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  }).toString();
  return Response.redirect(u.toString(), 302);
}
