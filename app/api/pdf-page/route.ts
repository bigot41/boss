import { chargeFree, checkFree, needKey } from "@/lib/quota";
import { APP_UA, hasHouseKey, OPENROUTER_URL, TOGETHER_URL } from "@/lib/together";
import { orError } from "@/lib/or-error";
import { isOpenRouterKey, readerKey } from "@/lib/reader-key";
import { bestFreeVisionModels } from "@/lib/free-models";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * One PDF page the text layer cannot give us (a scan, an image of text, garbled
 * glyphs), read by a vision model into Markdown. Qwen3.8 Flash is the vision
 * model Together serves per request; the dedicated OCR models (GLM-OCR,
 * DeepSeek-OCR-2) need their own endpoint. Checked 2026-10-10.
 */
const MODEL = "Qwen/Qwen3.8-Flash";
const PRICE = { inPerM: 0.15, outPerM: 0.47 };
/**
 * mode "layout": a page whose text layer reads but whose layout came out
 * badly (columns, tables, maths), read again in the background
 * (lib/upgrade.ts). Qwen3.5-9B scored 6.9/10 on such pages in
 * scripts/pdf-eval against 3.9 for the text layer, at about $0.0005 a page.
 */
const LAYOUT_MODEL = "Qwen/Qwen3.5-9B";
const LAYOUT_PRICE = { inPerM: 0.17, outPerM: 0.25 };
const MAX_IMAGE_CHARS = 3_500_000;

const PROMPT = `Transcribe this document page into clean Markdown, in reading order.
- Multiple columns: the whole left column first, then the next.
- Keep each paragraph whole on one line; join words hyphenated across line breaks.
- # and ## for headings, - for list items, Markdown tables for tables.
- Leave out page numbers, running headers and footers.
- For a picture or chart, write its caption only, if it has one. Never write image links.
- Write only what is on the page. No commentary, no code fences around the whole.`;

const LAYOUT_PROMPT = `${PROMPT}
- Maths as LaTeX between $ signs, inline, or $$ on its own line for a displayed equation.
- Keep equation numbers such as (3) beside their equation.`;

/** Reasoning some models print into the answer, and fences some wrap it in. */
function clean(md: string): string {
  let t = md.replace(/<think>[\s\S]*?<\/think>/g, "");
  if (t.includes("</think>")) t = t.slice(t.lastIndexOf("</think>") + 8);
  return t
    .replace(/^\s*```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i, "$1")
    // Author marks written as LaTeX ($^{1,2}$, $^{\dagger}$) read better as plain text.
    .replace(/\$\^\{?([^}$]{1,24})\}?\$/g, (_, m: string) => m.replace(/\\dagger/g, "†").replace(/\\ddagger/g, "‡").replace(/\\ast|\*/g, "\\*"))
    .replace(/^!\[[^\]]*\]\([^)]*\)\s*$/gm, "")
    .trim();
}

export async function POST(req: Request) {
  let body: { image?: string; apiKey?: string; mode?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }
  const image = body.image ?? "";
  if (!/^data:image\/(jpeg|png|webp);base64,/.test(image)) return Response.json({ error: "Send the page as an image." }, { status: 400 });
  if (image.length > MAX_IMAGE_CHARS) return Response.json({ error: "That page image is too large." }, { status: 413 });

  const { key: own, tz, no } = await readerKey(req, body.apiKey);
  if (no) return no;
  let free: Awaited<ReturnType<typeof checkFree>> | null = null;
  // Local add-on: without a pasted key, scanned pages go to OpenRouter's free vision models.
  const viaOR = own ? isOpenRouterKey(own) : Boolean(process.env.OPENROUTER_API_KEY);
  if (!own) {
    if (!hasHouseKey()) return needKey(null);
    free = await checkFree(req, 90);
    if (!free.ok) return needKey(free);
  }

  const layout = body.mode === "layout";
  const model = layout ? LAYOUT_MODEL : MODEL;
  const price = viaOR ? { inPerM: 0, outPerM: 0 } : layout ? LAYOUT_PRICE : PRICE;
  const pick = viaOR ? { models: await bestFreeVisionModels(Boolean(own)), reasoning: { enabled: false } } : { model, chat_template_kwargs: { enable_thinking: false } };

  let res: Response;
  try {
    res = await fetch(viaOR ? OPENROUTER_URL : TOGETHER_URL, {
      method: "POST",
      signal: req.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${own ?? (viaOR ? process.env.OPENROUTER_API_KEY : process.env.TOGETHER_API_KEY)}`, "User-Agent": APP_UA },
      body: JSON.stringify({
        ...pick,
        stream: true, // Qwen3.8 Flash only answers as a stream
        stream_options: { include_usage: true },
        temperature: 0,
        max_tokens: 4096,
        messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: image } }, { type: "text", text: layout ? LAYOUT_PROMPT : PROMPT }] }],
      }),
    });
  } catch {
    return Response.json({ error: "Could not reach the page reader." }, { status: 502 });
  }
  if (!res.ok && viaOR) {
    const why = orError(res.status, await res.text().catch(() => ""), res.headers, tz);
    return Response.json({ error: why.text, ...(why.daily ? { code: "daily", resetAt: why.daily.resetAt } : {}) }, { status: res.status === 401 || res.status === 429 ? res.status : 502 });
  }
  if (!res.ok || !res.body) {
    let msg = `The page reader answered ${res.status}.`;
    try {
      const j = (await res.json()) as { error?: { message?: string } | string };
      msg = typeof j.error === "string" ? j.error : j.error?.message ?? msg;
    } catch {}
    return Response.json({ error: msg }, { status: res.status === 401 || res.status === 429 ? res.status : 502 });
  }

  // Gather the stream: the content, and what it cost.
  let text = "";
  type Usage = { prompt_tokens?: number; completion_tokens?: number };
  let usage: Usage | null = null;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const data = line.trim().replace(/^data:\s*/, "");
      if (!data || data === "[DONE]" || !line.trim().startsWith("data:")) continue;
      try {
        const j = JSON.parse(data) as { choices?: { delta?: { content?: string } }[]; usage?: Usage };
        text += j.choices?.[0]?.delta?.content ?? "";
        if (j.usage) usage = j.usage;
      } catch {}
    }
  }

  if (free) {
    const cost = ((usage?.prompt_tokens ?? 1900) * price.inPerM + (usage?.completion_tokens ?? 1000) * price.outPerM) / 1_000_000;
    await chargeFree(free.subject, cost);
  }
  return Response.json({ markdown: clean(text) });
}
