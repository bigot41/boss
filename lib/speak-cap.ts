/** OpenRouter's free models share one daily request cap (resets 00:00 UTC). Reads a 429 answer for it. */
export type DailyCap = { message: string; resetAt: number };

/** The hour in the reader's own time zone; an unknown zone reads as UTC. */
function clock(at: number, tz?: string): string {
  const f = (timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "numeric", minute: "2-digit", hour12: true }).format(at).replace(":00", "").toLowerCase();
  try {
    if (tz) return f(tz);
  } catch {}
  return `${f("UTC")} UTC`;
}

export function dailyCap(bodyText: string, headers?: Headers, now = Date.now(), tz?: string, what = "free voice limit"): DailyCap | null {
  let j: { error?: { message?: string; metadata?: { headers?: Record<string, string>; limit_source?: string } } | string } = {};
  try {
    j = JSON.parse(bodyText);
  } catch {}
  const e = typeof j.error === "object" ? j.error : undefined;
  if (e?.metadata?.limit_source !== "openrouter_free_tier_daily" && !/per-day/i.test(e?.message ?? "")) return null;
  const raw = Number(e?.metadata?.headers?.["X-RateLimit-Reset"] ?? headers?.get("x-ratelimit-reset"));
  // Milliseconds since 1970 when it is that big; otherwise the next 00:00 UTC.
  let resetAt = Number.isFinite(raw) && raw > 1e12 ? raw : Number.isFinite(raw) && raw > 1e9 ? raw * 1000 : 0;
  if (resetAt <= now) resetAt = (Math.floor(now / 86_400_000) + 1) * 86_400_000;
  const many = what.endsWith("s");
  return { message: `Today's ${what} ${many ? "are" : "is"} used up. ${many ? "They come back" : "It resets"} at ${clock(resetAt, tz)}.`, resetAt };
}
