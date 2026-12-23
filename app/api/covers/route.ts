import { auth } from "@clerk/nextjs/server";
import { saveCover } from "@/lib/db";
import { isTopic } from "@/lib/library";
import { describeCover, hasCoverWorker, paintCover } from "@/lib/paint";
import { checkFree, needKey } from "@/lib/quota";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Paint a cover for one text, opt-in from the reader's settings. Signed in,
 * it is kept with the account, so other devices fetch it instead of painting
 * it again. The picture comes back as an image; the book's proper title and
 * author, when the art director knew them, ride along in X-Book.
 */
export async function POST(req: Request) {
  let body: { id?: string; scene?: string; title?: string; author?: string; topic?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max).trim() : "");
  const id = str(body.id, 120);
  const title = str(body.title, 200);
  const scene = str(body.scene, 300);
  if (!id || (!scene && !title)) return Response.json({ error: "id and either scene or title are required." }, { status: 400 });
  if (!hasCoverWorker()) return Response.json({ error: "Covers are not set up." }, { status: 503 });
  const free = await checkFree(req, 12);
  if (!free.ok) return needKey(free);

  const topic = isTopic(body.topic) ? body.topic : "unsorted";
  const brief =
    (title && (await describeCover({ title, author: str(body.author, 120) || undefined, topic, hint: scene || undefined, signal: req.signal }))) ||
    (scene ? { picture: scene, colours: "" } : null);
  if (!brief) return Response.json({ error: "No picture came to mind. Try again." }, { status: 502 });

  const r = await paintCover(brief, req.signal);
  if (!r.ok) return Response.json({ error: r.error }, { status: r.status });

  const { userId } = await auth();
  if (userId && process.env.DATABASE_URL) await saveCover(userId, id, r.image).catch(() => {});
  return new Response(new Blob([r.image as Uint8Array<ArrayBuffer>]), {
    headers: {
      "Content-Type": r.type,
      "Cache-Control": "private, no-store",
      "X-Book": encodeURIComponent(JSON.stringify({ title: brief.title, author: brief.author })),
    },
  });
}
