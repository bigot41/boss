/**
 * A painted cover for one text, on the server. A free text model works out
 * which book it is and offers three pictures from it; the first one that can
 * be painted cleanly goes to the picture model, always in the same style, so
 * the shelf reads as one series. When no picture can be made the book keeps
 * its plain cover: a drawing made any other way looked worse than none.
 */

import { TOPIC, type TopicKey } from "./library";
import { APP_UA } from "./together";

export const hasCoverWorker = () => Boolean(process.env.CF_COVER_URL?.trim() && process.env.CF_COVER_KEY?.trim());

const MODEL = "@cf/black-forest-labs/flux-2-klein-9b";

export type CoverBrief = { picture: string; colours: string; title?: string; author?: string };

const ART_DIRECTOR = (title: string, author?: string, shelf?: string, hint?: string) => `You choose the picture for the front cover of a book, for a series of clean, simple illustrated covers. A painter will paint exactly what you write. The painter has never heard of the book.

First work out which book this is. The name may come from a messy file name, with the author mixed into it.

Then write three different pictures, best first. Each shows ONE thing from the book that its readers would recognise: its most famous place, object, person or moment. For a book of ideas, use an everyday scene that shows its main idea at a glance, even to a child. The best one is clear at the size of a stamp and could belong to no other book.

Good pictures:
- The Old Man and the Sea: a tiny wooden rowing boat seen from above on flat green water, with the dark shape of an enormous fish under it.
- Dune: a lone hooded figure walking along the crest of a huge orange dune, two pale moons low in the sky.
- Thinking, Fast and Slow: a brown hare asleep on the back of a walking tortoise, on a plain yellow ground.

Rules for every picture:
- One main subject, whole and large, in a place that makes sense for it. One smaller thing beside it at most. Big plain areas around it.
- Say what it looks like, not what it means. No ideas, feelings, holograms, or things merged into other things.
- People small or seen from behind, never a close-up face or hands.
- Nothing that carries writing: no coins, papers, letters, open books, signs, maps, clocks or screens.

Book: ${title}${author ? ` by ${author}` : ""}${shelf ? `\nShelf: ${shelf}` : ""}${hint ? `\nA reader's note on it: ${hint}` : ""}

Reply with JSON only: {"title": "the book's proper title, no subtitle", "author": "its author, or empty if you are not sure", "pictures": [{"picture": "20 to 40 plain words", "colours": "three colours for it, by name, one of them bright"}, {...}, {...}]}`;

/** What the picture model gets wrong: it letters anything that carries writing, and mangles hands and faces up close. */
const UNPAINTABLE =
  /\b(coins?|papers?|parchments?|documents?|letters?|envelopes?|books?|pages?|scrolls?|ledgers?|signs?|maps?|charts?|clocks?|screens?|posters?|stamp(?:ed|s)?|inscri\w+|engrav\w+|text|words?|numbers?|equations?|formulas?|hologra\w+|symbols?|logos?|hands?|palms?|fingers?|faces?)\b/i;

const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/["\u201c\u201d]+/g, "").replace(/\s+/g, " ").trim().slice(0, max) : "");

/** The art director's answer, as one picture to paint: the first that paints cleanly, or failing that the first. */
export function readBrief(raw: string): CoverBrief | null {
  let d: { title?: unknown; author?: unknown; pictures?: unknown };
  try {
    d = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? "");
  } catch {
    return null;
  }
  const pictures = (Array.isArray(d.pictures) ? d.pictures : [])
    .map((p: { picture?: unknown; colours?: unknown } | null) => ({ picture: text(p?.picture, 400), colours: text(p?.colours, 120) }))
    .filter((p) => p.picture);
  const best = pictures.find((p) => !UNPAINTABLE.test(p.picture)) ?? pictures[0];
  return best ? { ...best, title: text(d.title, 200) || undefined, author: text(d.author, 120) || undefined } : null;
}

/** The one style every cover is painted in. */
export const coverPrompt = ({ picture, colours }: Pick<CoverBrief, "picture" | "colours">) =>
  `${picture.replace(/\.?$/, ".")} Modern illustrated paperback cover, screen print with crisp confident drawing, real detail and shading in the main subject, big simple background, long shadows.${colours ? ` Limited palette: ${colours}.` : ""} Fine paper grain. Well proportioned, clean shapes, everything whole and easy to recognise. Portrait, the subject fills the middle of the picture, calm space at the top. No text, no letters, no border.`;

export async function describeCover(req: { title: string; author?: string; topic?: TopicKey; hint?: string; signal?: AbortSignal }): Promise<CoverBrief | null> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) return null;
  const shelf = req.topic && req.topic !== "unsorted" ? TOPIC[req.topic]?.name : undefined;
  const { bestFreeModels } = await import("./free-models");
  try {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      signal: req.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "User-Agent": APP_UA },
      body: JSON.stringify({
        models: await bestFreeModels(),
        reasoning: { enabled: false },
        temperature: 0.7,
        max_tokens: 700,
        messages: [{ role: "user", content: ART_DIRECTOR(req.title, req.author, shelf, req.hint) }],
      }),
    });
    const j = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    return readBrief(j.choices?.[0]?.message?.content ?? "");
  } catch {
    return null;
  }
}

/** Paint it with the app's own Cloudflare worker, on its free daily allowance. */
export async function paintCover(brief: CoverBrief, signal?: AbortSignal): Promise<{ ok: true; image: Uint8Array; type: string } | { ok: false; status: number; error: string }> {
  let res: Response;
  try {
    res = await fetch(process.env.CF_COVER_URL!.trim(), {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json", authorization: `Bearer ${process.env.CF_COVER_KEY!.trim()}`, "User-Agent": APP_UA },
      // 512x768 is 2:3 (no crop) and costs ~550 neurons: ~18 free covers a day.
      body: JSON.stringify({ prompt: coverPrompt(brief), model: MODEL, width: 512, height: 768 }),
    });
  } catch (e) {
    return { ok: false, status: 502, error: `Could not reach the cover painter: ${String(e)}` };
  }
  if (res.status === 429) return { ok: false, status: 429, error: "Today's free covers are used up." };
  const type = res.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
  const image = res.ok && type.startsWith("image/") ? new Uint8Array(await res.arrayBuffer()) : null;
  if (!image?.length) return { ok: false, status: 502, error: `The cover painter answered ${res.status}.` };
  return { ok: true, image, type };
}
