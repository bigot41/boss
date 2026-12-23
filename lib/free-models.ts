/**
 * Local add-on: pick the best free OpenRouter models, live.
 *
 * OpenRouter's free list rotates, so the list is re-read from its public
 * /models endpoint every 6 hours. Known-good models go first in the order
 * below (tested on reading questions 2026-12-02); free models that appear
 * later are ranked by size parsed from their id (e.g. "550b"). A request
 * gets the top two plus openrouter/free (OpenRouter's own random free
 * router) as the last resort: OpenRouter tries them in order, so a model
 * that is rate-limited or gone is skipped.
 */

const PREFERRED = [
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "google/gemma-4-31b-it:free",
  "nvidia/nemotron-3.5-super-vl:free",
  "nvidia/nemotron-3.5-lightning:free",
  "google/gemma-4-26b-a4b-it:free",
];
/** Too small, or not for chat. */
const SKIP = /liquid\/lfm|toolcall|lyria|-1\.?\db|-[1-4]b/;
const LAST_RESORT = "openrouter/free";
const TTL = 6 * 60 * 60 * 1000;

type OrModel = { id: string; pricing?: { prompt?: string; completion?: string }; architecture?: { input_modalities?: string[]; output_modalities?: string[] } };

let cache: { at: number; ids: string[]; vision: string[] } | null = null;
/** Free models that read images, for scanned PDF pages. Best first. */
const VISION_PREFERRED = ["google/gemma-4-31b-it:free", "nvidia/nemotron-3.5-super-vl:free", "google/gemma-4-26b-a4b-it:free"];

const size = (id: string) => Number(/(\d+)b\b/i.exec(id)?.[1] ?? 0);

function rank(models: OrModel[]): string[] {
  const free = models
    .filter((m) => m.id.endsWith(":free") || (m.pricing?.prompt === "0" && m.pricing?.completion === "0"))
    .filter((m) => m.id !== LAST_RESORT && !m.id.startsWith("openrouter/") && !SKIP.test(m.id))
    .filter((m) => !m.architecture?.output_modalities || m.architecture.output_modalities.includes("text"))
    .map((m) => m.id);
  const known = PREFERRED.filter((id) => free.includes(id));
  const rest = free.filter((id) => !PREFERRED.includes(id)).sort((a, b) => size(b) - size(a));
  return [...known, ...rest];
}

async function load() {
  if (!cache || Date.now() - cache.at > TTL) {
    try {
      const res = await fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(8000) });
      const j = (await res.json()) as { data: OrModel[] };
      const ids = rank(j.data);
      const sees = new Set(j.data.filter((m) => m.architecture?.input_modalities?.includes("image")).map((m) => m.id));
      const vision = [...VISION_PREFERRED.filter((id) => sees.has(id)), ...ids.filter((id) => sees.has(id) && !VISION_PREFERRED.includes(id))];
      cache = { at: Date.now(), ids, vision };
    } catch {
      // Offline or OpenRouter down: keep the last list, or fall back to the preferred one.
      cache ??= { at: Date.now() - TTL + 60_000, ids: PREFERRED, vision: VISION_PREFERRED };
    }
  }
  return cache;
}

/** On a reader's own key (`strict`) only models that can't cost them anything, even if a price changes since the list was read. */
const neverPaid = (id: string) => id.endsWith(":free") || id === LAST_RESORT;

/**
 * Up to 3 model ids (OpenRouter's limit) for its `models` fallback list, best first.
 * Tier 0: the three strongest. Tier 1, when those are all busy: the next two, then the random free router.
 * (The random router used to be third in tier 0, so a busy top model meant a small one answered.)
 */
export async function bestFreeModels(tier = 0, strict = false): Promise<string[]> {
  const ids = (await load()).ids.filter((id) => !strict || neverPaid(id));
  return tier === 0 ? ids.slice(0, 3) : [...ids.slice(3, 5), LAST_RESORT];
}

/** Up to 3 free models that read images (OpenRouter's random router may pick one that can't). */
export async function bestFreeVisionModels(strict = false): Promise<string[]> {
  return (await load()).vision.filter((id) => !strict || neverPaid(id)).slice(0, 3);
}
