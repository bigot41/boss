import { auth } from "@clerk/nextjs/server";
import { loadCover } from "@/lib/db";

export const runtime = "nodejs";

/** A cover painted on another device, from the reader's account. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Sign in to sync." }, { status: 401 });
  const jpeg = await loadCover(userId, (await params).id);
  if (!jpeg) return Response.json({ error: "Not found." }, { status: 404 });
  const isSvg = jpeg[0] === 0x3c;
  const isWebp = jpeg.length > 12 && jpeg[0] === 0x52 && jpeg[1] === 0x49 && jpeg[2] === 0x46 && jpeg[3] === 0x46 && jpeg[8] === 0x57 && jpeg[9] === 0x45 && jpeg[10] === 0x42 && jpeg[11] === 0x50;
  const contentType = isSvg ? "image/svg+xml" : isWebp ? "image/webp" : "image/jpeg";
  return new Response(new Blob([jpeg as Uint8Array<ArrayBuffer>]), { headers: { "Content-Type": contentType, "Cache-Control": "private, max-age=31536000, immutable" } });
}
