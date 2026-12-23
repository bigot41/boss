import { checkFree, needKey } from "@/lib/quota";
import { alignStarts, encodeStarts } from "@/lib/words";
import { dailyCap } from "@/lib/speak-cap";
import { guestClip, isOpenRouterKey, readerKey } from "@/lib/reader-key";
import { azureSpeak, edgeSpeak } from "@/lib/edge-tts";
import { APP_UA } from "@/lib/together";
import { EDGE_VOICES, FISH_MAX_CHARS, FISH_MODELS, HEYGEN_MAX_CHARS, HEYGEN_MODEL, HEYGEN_VOICES, OR_TTS_URL, TTS_MAX_CHARS, TTS_MODEL, TTS_URL, TTS_VOICE } from "@/lib/voice";

export const runtime = "nodejs";
// Fish takes 30-90 s for a packed ~4 min clip: 60 s cut a third of them off (504) and the reader fell back to the device voice.
export const maxDuration = 300;

/**
 * One passage, spoken. With the reader's own Together key, Cartesia on Together.
 * Local add-on: otherwise the owner's free OpenRouter voices (Fish Audio as MP3,
 * HeyGen as raw PCM wrapped into a WAV here).
 */
export async function POST(req: Request) {
  let body: { text?: string; apiKey?: string; engine?: string; voice?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }
  const text = (body.text ?? "").trim();
  if (!text) return Response.json({ error: "Nothing to read." }, { status: 400 });

  const { key: apiKey, tz, no } = await readerKey(req, body.apiKey, 120);
  if (no) return no;
  // A reader's own OpenRouter key: the same voices as the owner's, on their allowance.
  const guest = isOpenRouterKey(apiKey) ? apiKey : undefined;
  const maxChars = (!apiKey || guest) && (!body.engine || body.engine === "fish") ? FISH_MAX_CHARS : TTS_MAX_CHARS;
  if (text.length > maxChars + 200) return Response.json({ error: "That passage is too long to read in one go." }, { status: 413 });
  if (apiKey && !guest) return together(req, text, apiKey);

  if (body.engine === "edge") {
    if (guest) {
      if (!(await guestClip(req, guest))) return Response.json({ error: "The online voice is resting.", code: "resting" }, { status: 429 });
    } else {
      const state = await checkFree(req, 120);
      if (!state.ok) return needKey(state);
    }
    const voice = EDGE_VOICES.some((v) => v.id === body.voice) ? body.voice! : EDGE_VOICES[0].id;
    try {
      const out = await edgeSpeak(text, voice, req.signal);
      return new Response(out.bytes, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", ...timing(text, out.words) } });
    } catch (e) {
      const azKey = process.env.AZURE_SPEECH_KEY;
      const azRegion = process.env.AZURE_SPEECH_REGION;
      if (azKey && azRegion && !req.signal.aborted) {
        try {
          const bytes = await azureSpeak(text, voice, azKey, azRegion, req.signal);
          return new Response(bytes, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
        } catch {}
      }
      return Response.json({ error: e instanceof Error ? e.message : "The Edge voice did not answer." }, { status: 502 });
    }
  }

  const orKey = guest ?? process.env.OPENROUTER_API_KEY;
  if (!orKey) return needKey(null, "This voice isn't set up on the server. Pick another in the player.");
  if (!guest) {
    const state = await checkFree(req, 120);
    if (!state.ok) return needKey(state);
  }

  if (body.engine === "heygen") {
    if (text.length > HEYGEN_MAX_CHARS + 50) return Response.json({ error: "That passage is too long for this voice." }, { status: 413 });
    const voice = HEYGEN_VOICES.some((v) => v.id === body.voice) ? body.voice! : "lucian";
    const out = await speakTimed(req, orKey, { model: HEYGEN_MODEL, input: text, voice, response_format: "pcm" });
    if (!out.ok) return fail(out.res, tz);
    const ct = out.type;
    // Confirmed live: "audio/pcm;rate=44100;channels=1" in both the JSON and the plain answer.
    const rate = Number(/rate=(\d+)/.exec(ct)?.[1] ?? 44100);
    const channels = Number(/channels=(\d+)/.exec(ct)?.[1] ?? 1);
    return new Response(wav(out.bytes, rate, channels), { headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store", ...timing(text, out.words) } });
  }

  // Fish: the newest free model first, the older one when it is busy.
  const voice = /^[0-9a-f]{32}$/.test(body.voice ?? "") ? body.voice : undefined;
  let out: Spoken | null = null;
  for (const model of FISH_MODELS) {
    // Word times only for short passages: OpenRouter gives up on Fish's timestamp answer after 30 s (504
    // "Timed out reading the Fish Audio timestamps response"), and a packed ~3,000-char clip takes ~35 s.
    const payload = { model, input: text, response_format: "mp3", ...(voice ? { voice } : {}) };
    if (text.length > FISH_TIMED_MAX) {
      // No word times asked: pass the MP3 through as Fish makes it, so the player can start within a second.
      const res = await orSpeak(req, orKey, payload);
      if (res.ok && res.body && (res.headers.get("content-type") ?? "").startsWith("audio/")) {
        return new Response(res.body, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
      }
      out = res.ok
        ? { ok: false, res: Response.json({ error: { message: "The voice sent back no audio." } }, { status: 502 }) }
        : { ok: false, res, daily: res.status === 429 && !!dailyCap(await res.clone().text(), res.headers) };
    } else out = await speakTimed(req, orKey, payload);
    // Free-model rate limits (429) are shared across all free models on OpenRouter: only fall back on 5xx outages.
    if (out.ok || out.daily || out.res.status < 500) break;
  }
  if (!out!.ok) return fail(out!.res, tz);
  return new Response(out!.bytes, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", ...timing(text, out!.words) } });
}

/** Fish passages longer than this are asked without word times (the player estimates them). */
const FISH_TIMED_MAX = 1200;
/** Models that answered a timed request with a 4xx: skip the timed call from now on. */
const untimed = new Set<string>();

type Word = { text: string; start: number };
type Spoken = { ok: true; bytes: Uint8Array<ArrayBuffer>; type: string; words: Word[] | null } | { ok: false; res: Response; daily?: boolean };

/**
 * One passage, spoken, with the voice's own word times (OpenRouter's timestamp_granularities).
 * Voices that don't offer them are asked again without, and the player estimates instead.
 */
async function speakTimed(req: Request, key: string, payload: Record<string, unknown>, timed = true): Promise<Spoken> {
  const model = String(payload.model);
  let res: Response | null = null;
  if (timed && !untimed.has(model)) {
    res = await orSpeak(req, key, { ...payload, timestamp_granularities: ["word"] });
    // Any other 4xx (400, 404 "no endpoints", 422...) means no word times here: ask again without,
    // and remember it. 401/402/429 are about the key or the load, not the feature.
    if (!res.ok && res.status >= 400 && res.status < 500 && ![401, 402, 429].includes(res.status)) {
      res = null;
      untimed.add(model);
    } else if (!res.ok && res.status >= 500 && !req.signal.aborted) {
      // The timed answer timed out or broke: the same voice usually reads fine without word times.
      res = null;
    }
  }
  res ??= await orSpeak(req, key, payload);
  if (!res.ok) return { ok: false, res, daily: res.status === 429 && !!(await dailyCap(await res.clone().text(), res.headers)) };
  const ct = res.headers.get("content-type") ?? "";
  if (ct.includes("json")) {
    try {
      const j = (await res.json()) as { audio?: string; media_type?: string; words?: Word[] };
      if (j.audio) {
        const bytes = new Uint8Array(Buffer.from(j.audio, "base64"));
        return { ok: true, bytes, type: j.media_type ?? "", words: Array.isArray(j.words) ? j.words : null };
      }
    } catch {}
    return { ok: false, res: Response.json({ error: { message: "The voice sent back no audio." } }, { status: 502 }) };
  }
  return { ok: true, bytes: new Uint8Array(await res.arrayBuffer()), type: ct, words: null };
}

/** The word start times, lined up to the passage's own words, as a response header. */
function timing(text: string, words: Word[] | null): Record<string, string> {
  const starts = words ? alignStarts(text, words) : null;
  return starts ? { "X-Word-Starts": encodeStarts(starts) } : {};
}

async function orSpeak(req: Request, key: string, payload: Record<string, unknown>): Promise<Response> {
  try {
    return await fetch(OR_TTS_URL, {
      method: "POST",
      signal: req.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "User-Agent": APP_UA, "X-Title": "Gloss" },
      body: JSON.stringify(payload),
    });
  } catch {
    return Response.json({ error: { message: "Could not reach the voice. Check your connection." } }, { status: 502 });
  }
}

async function fail(res: Response, tz?: string): Promise<Response> {
  if (res.status === 429) {
    const cap = dailyCap(await res.clone().text().catch(() => ""), res.headers, Date.now(), tz);
    if (cap) return Response.json({ error: cap.message, code: "daily", resetAt: cap.resetAt }, { status: 429 });
  }
  let msg = `The voice answered ${res.status}.`;
  try {
    const j = (await res.json()) as { error?: { message?: string } | string };
    msg = typeof j.error === "string" ? j.error : j.error?.message ?? msg;
  } catch {}
  if (res.status === 429) msg = "The free voice is busy. Switching to this device's voice.";
  return Response.json({ error: msg, code: res.status === 429 ? "busy" : undefined }, { status: res.status === 429 ? 429 : 502 });
}

/** 16-bit PCM behind a 44-byte WAV header. */
function wav(pcm: Uint8Array, rate: number, channels: number): ArrayBuffer {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + pcm.length, true);
  str(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * channels * 2, true);
  v.setUint16(32, channels * 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out.buffer;
}

/** The reader's own Together key: Cartesia, streamed straight through. */
async function together(req: Request, text: string, apiKey: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(TTS_URL, {
      method: "POST",
      signal: req.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}`, "User-Agent": APP_UA },
      body: JSON.stringify({ model: TTS_MODEL, voice: TTS_VOICE, input: text, response_format: "mp3" }),
    });
  } catch {
    return Response.json({ error: "Could not reach the voice. Check your connection." }, { status: 502 });
  }
  if (!res.ok || !res.body) {
    if (res.status === 401) return Response.json({ error: "Together rejected that API key. Check it and try again." }, { status: 401 });
    return fail(res);
  }
  return new Response(res.body, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
}
