import { bestFreeModels } from "@/lib/free-models";
import {
  buildAdjudicatePrompt,
  buildContentsPrompt,
  buildTypoChecksPrompt,
  buildTypoMarksPrompt,
  buildTyposPrompt,
  buildTypoWordsPrompt,
  normalizeAdjudicationPayload,
  normalizeContentsPayload,
  normalizeTypoChecksPayload,
  normalizeTypoMarksPayload,
  normalizeTyposPayload,
  normalizeTypoWordsPayload,
} from "@/lib/format-prompts";
import { chargeFree, checkFree, needKey } from "@/lib/quota";
import { orError, type OrError } from "@/lib/or-error";
import { isOpenRouterKey, readerKey } from "@/lib/reader-key";
import type { HeadDraft } from "@/lib/contents-check";
import type { AmbiguousCase } from "@/lib/smart-format";
import { LIST_CHARS, MARKS_PER_REQ, PAGE, PIECES_PER_PAGE, type Check } from "@/lib/typo-check";
import { APP_UA, hasHouseKey, OPENROUTER_URL, TOGETHER_URL } from "@/lib/together";

export const runtime = "nodejs";
// A big page of a bad scan has taken a free model 50 seconds.
export const maxDuration = 120;

const MAX_CASES_PER_REQ = 50;
const MAX_HEADS_PER_REQ = 100;
const MAX_CHECKS_PER_REQ = 50;
const FALLBACK_CHAT_MODEL = "Qwen/Qwen3-235B-A22B-Instruct-2507-tput";

type ReqBody = {
  mode?: "adjudicate" | "contents" | "typos" | "typo-checks" | "typo-words" | "typo-marks";
  bookTitle?: string;
  author?: string;
  cases?: AmbiguousCase[];
  heads?: HeadDraft[];
  texts?: string[];
  checks?: Check[];
  words?: string[];
  marks?: string[];
  apiKey?: string;
};

async function callModel(opts: {
  url: string;
  key: string;
  body: Record<string, unknown>;
  signal: AbortSignal;
  tz?: string;
}): Promise<{ ok: boolean; status: number; retryAfter?: string; content: string; model?: string; usage?: { prompt_tokens?: number; completion_tokens?: number }; error?: string; why?: OrError }> {
  try {
    const res = await fetch(opts.url, {
      method: "POST",
      signal: opts.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${opts.key}`,
        "User-Agent": APP_UA,
      },
      body: JSON.stringify(opts.body),
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = `Formatter returned ${res.status}.`;
      try {
        const j = JSON.parse(text) as { error?: { message?: string } | string };
        msg = typeof j.error === "string" ? j.error : j.error?.message ?? msg;
      } catch {}
      const why = opts.url === OPENROUTER_URL ? orError(res.status, text, res.headers, opts.tz) : undefined;
      const wait = why?.daily ? String(Math.ceil((why.daily.resetAt - Date.now()) / 1000)) : (res.headers.get("Retry-After") ?? undefined);
      return { ok: false, status: res.status, retryAfter: wait, content: "", error: why?.text ?? msg, why };
    }
    const j = JSON.parse(text) as {
      model?: string;
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    return {
      ok: true,
      status: 200,
      content: j.choices?.[0]?.message?.content ?? "",
      model: j.model,
      usage: j.usage,
    };
  } catch {
    return { ok: false, status: 502, content: "", error: "Could not reach formatting model." };
  }
}

export async function POST(req: Request) {
  let body: ReqBody;
  try {
    body = (await req.json()) as ReqBody;
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }

  const { key: own, tz, no } = await readerKey(req, body.apiKey);
  if (no) return no;
  const viaOR = !own ? Boolean(process.env.OPENROUTER_API_KEY) : isOpenRouterKey(own);
  const strict = viaOR && Boolean(own);
  const key = own ?? (viaOR ? process.env.OPENROUTER_API_KEY : process.env.TOGETHER_API_KEY);

  let free: Awaited<ReturnType<typeof checkFree>> | null = null;
  if (!own) {
    if (!hasHouseKey() || !key) return needKey(null);
    free = await checkFree(req, 40);
    if (!free.ok) return needKey(free);
  }
  if (!key) return needKey(null);

  const bookTitle = (typeof body.bookTitle === "string" ? body.bookTitle : "Untitled").slice(0, 140);
  const author = typeof body.author === "string" ? body.author.slice(0, 140) : undefined;
  const MODES = ["contents", "typos", "typo-checks", "typo-words", "typo-marks"] as const;
  const mode = MODES.find((m) => m === body.mode) ?? "adjudicate";
  const strings = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((t): t is string => typeof t === "string").slice(0, max) : []);
  const tooMuch = (list: string[]) => list.reduce((n, t) => n + t.length, 0) > PAGE;

  let prompt: { system: string; user: string };
  if (mode === "contents") {
    const heads = Array.isArray(body.heads) ? body.heads.slice(0, MAX_HEADS_PER_REQ) : [];
    if (!heads.length) return Response.json({ patches: [], upstreamCalls: 0 });
    prompt = buildContentsPrompt({ bookTitle, author, heads });
  } else if (mode === "typos") {
    const texts = Array.isArray(body.texts) ? body.texts.filter((t) => typeof t === "string").slice(0, PIECES_PER_PAGE) : [];
    if (!texts.length) return Response.json({ fixes: [], upstreamCalls: 0 });
    if (texts.reduce((n, t) => n + t.length, 0) > PAGE) return Response.json({ error: "Too much text for one request." }, { status: 413 });
    prompt = buildTyposPrompt({ bookTitle, author, texts });
  } else if (mode === "typo-words") {
    const words = strings(body.words, LIST_CHARS);
    if (!words.length) return Response.json({ words: [], upstreamCalls: 0 });
    if (tooMuch(words)) return Response.json({ error: "Too much text for one request." }, { status: 413 });
    prompt = buildTypoWordsPrompt({ bookTitle, author, words });
  } else if (mode === "typo-marks") {
    const marks = strings(body.marks, MARKS_PER_REQ);
    if (!marks.length) return Response.json({ mends: [], upstreamCalls: 0 });
    if (tooMuch(marks)) return Response.json({ error: "Too much text for one request." }, { status: 413 });
    prompt = buildTypoMarksPrompt({ bookTitle, author, marks });
  } else if (mode === "typo-checks") {
    const checks = Array.isArray(body.checks) ? body.checks.filter((c) => typeof c?.text === "string" && typeof c.bad === "string" && typeof c.good === "string").slice(0, MAX_CHECKS_PER_REQ) : [];
    if (!checks.length) return Response.json({ accepted: [], upstreamCalls: 0 });
    if (checks.reduce((n, c) => n + c.text.length + c.bad.length + c.good.length, 0) > PAGE) return Response.json({ error: "Too much text for one request." }, { status: 413 });
    prompt = buildTypoChecksPrompt({ bookTitle, author, checks });
  } else {
    const cases = Array.isArray(body.cases) ? body.cases.slice(0, MAX_CASES_PER_REQ) : [];
    if (!cases.length) return Response.json({ decisions: [], upstreamCalls: 0 });
    prompt = buildAdjudicatePrompt({ bookTitle, author, cases });
  }

  const messages = [
    { role: "system", content: prompt.system },
    { role: "user", content: prompt.user },
  ];

  const maxTokens = mode === "adjudicate" || mode === "typo-checks" ? 2048 : 4096;
  const url = viaOR ? OPENROUTER_URL : TOGETHER_URL;
  let upstreamCalls = 0;
  let attempt = await callModel({
    url,
    key,
    tz,
    signal: req.signal,
    body: {
      ...(viaOR ? { models: await bestFreeModels(0, strict), reasoning: { enabled: false } } : { model: FALLBACK_CHAT_MODEL }),
      temperature: 0,
      max_tokens: maxTokens,
      messages,
    },
  });
  upstreamCalls++;

  if (!attempt.ok && viaOR && (attempt.status === 429 || attempt.status >= 500) && attempt.why?.retry !== false) {
    const tier1 = await bestFreeModels(1, strict);
    attempt = await callModel({
      url,
      key,
      tz,
      signal: req.signal,
      body: {
        models: tier1,
        reasoning: { enabled: false },
        temperature: 0,
        max_tokens: maxTokens,
        messages,
      },
    });
    upstreamCalls++;
  }

  if (!attempt.ok) {
    const status = [401, 403, 429].includes(attempt.status) ? attempt.status : 502;
    // The caller backs off by this (lib/format-hybrid.ts) instead of asking again at once.
    const headers: Record<string, string> = {};
    if (attempt.retryAfter) headers["Retry-After"] = attempt.retryAfter;
    return Response.json(
      { error: attempt.error ?? "Formatter unavailable.", unavailable: true, upstreamCalls, ...(attempt.why?.daily ? { code: "daily", resetAt: attempt.why.daily.resetAt } : {}) },
      { status, headers }
    );
  }

  if (free && !viaOR) {
    const cost = ((attempt.usage?.prompt_tokens ?? 1200) * 0.2 + (attempt.usage?.completion_tokens ?? 400) * 0.6) / 1_000_000;
    await chargeFree(free.subject, cost);
  }

  if (mode === "contents") {
    const patches = normalizeContentsPayload(attempt.content);
    if (!patches) return Response.json({ error: "The model's answer was not usable.", unavailable: true, upstreamCalls }, { status: 502 });
    return Response.json({ patches, model: attempt.model, upstreamCalls });
  }

  if (mode !== "adjudicate") {
    // An empty reply is a failure to try again. One that is not the JSON asked for would only come back the same: it fixes nothing.
    if (!attempt.content.trim()) return Response.json({ error: "The model did not answer.", unavailable: true, upstreamCalls }, { status: 502 });
    const answer =
      mode === "typos"
        ? { fixes: normalizeTyposPayload(attempt.content) ?? [] }
        : mode === "typo-words"
          ? { words: normalizeTypoWordsPayload(attempt.content) ?? [] }
          : mode === "typo-marks"
            ? { mends: normalizeTypoMarksPayload(attempt.content) ?? [] }
            : { accepted: normalizeTypoChecksPayload(attempt.content) ?? [] };
    return Response.json({ ...answer, model: attempt.model, upstreamCalls });
  }

  return Response.json({
    decisions: normalizeAdjudicationPayload(attempt.content),
    model: attempt.model,
    upstreamCalls,
  });
}
