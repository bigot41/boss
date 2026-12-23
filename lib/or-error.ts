/** What an OpenRouter error means for the reader, in their words. */
import { dailyCap, type DailyCap } from "./speak-cap";

export type OrError = { text: string; daily: DailyCap | null; /** Another free model may still answer. */ retry: boolean };

export function orError(status: number, body: string, headers?: Headers, tz?: string): OrError {
  let msg = "";
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string };
    msg = typeof j.error === "string" ? j.error : (j.error?.message ?? "");
  } catch {}
  const no = (text: string): OrError => ({ text, daily: null, retry: false });
  if (status === 429) {
    const daily = dailyCap(body, headers, Date.now(), tz, "free AI requests");
    if (daily) return { text: daily.message, daily, retry: false };
    // The account's own limit a minute: another model would be refused the same.
    if (/per-min/i.test(msg)) return no("That's a lot at once for a free key. Wait a minute, then try again.");
    return { text: "The free models are busy. Try again in a moment.", daily: null, retry: true };
  }
  if (status === 401) return no("OpenRouter doesn't accept this key. Connect it again in Settings.");
  if (status === 402) return no("OpenRouter says this account's balance is below zero, and stops free models until it is topped up.");
  if (status === 404 && /data policy|privacy/i.test(msg)) return no("Your OpenRouter account has free models switched off. Allow them at openrouter.ai/settings/privacy, then try again.");
  return { text: `OpenRouter answered ${status}${msg ? `: ${msg.slice(0, 200)}` : "."}`, daily: null, retry: status !== 400 };
}
