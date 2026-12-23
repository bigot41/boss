/**
 * Sorting a text onto the library's shelves, on the server: one small call
 * to the fast model with the title and the opening, which picks a topic from
 * the fixed list, a few tags, and a scene for a painted cover. Never in the
 * way of an import: a failure leaves the text in Unsorted.
 */

import { cleanTags, TOPICS, topicOf, type Shelving } from "./library";
import { EXCERPT_CHARS, readsAsStory } from "./excerpt";
import type { DailyCap } from "./speak-cap";
import { completeJSON, DEFAULT_MODEL } from "./together";

export type ShelveInput = { title: string; author?: string; source?: string; dek?: string; excerpt?: string };

const SYSTEM = `You shelve texts in a reader's personal library.

First use what you know about the title and author: a well-known book is shelved by what it is, not by its opening page (front matter, copyright and contents pages say little). Then decide whether the text is fiction: a novel, a story, a story collection, poetry or a play, even when it is set in a real period or is about AI, science or history. Characters speaking in quotation marks, a narrator and a plot are signs of fiction; a historical setting is not a sign of history. Any fiction goes to "fiction". Only a work that sets out to explain what really happened, such as a biography or a history of a person or era, goes to "history".

Pick the one topic that fits best, by its key:
${TOPICS.filter((t) => t.key !== "unsorted")
  .map((t) => `- ${t.key}: ${t.hint}`)
  .join("\n")}

Then up to 3 tags: short lowercase words or phrases that say what the text is about, more specific than the topic (e.g. "speculative decoding", "hiring", "stoicism").

Then a scene for a wordless book-cover illustration of the text: one concrete visual metaphor with people, objects or a place, under 30 words. No text, letters, numbers, logos or screens with writing. No real people's likenesses.

Reply with JSON only, with fiction first: {"fiction": true or false, "topic": "<key>", "tags": ["..."], "scene": "..."}. When fiction is true the topic is "fiction".`;

export async function classify(
  input: ShelveInput,
  opts: { apiKey?: string; tz?: string; signal?: AbortSignal } = {}
): Promise<{ ok: true; shelving: Shelving; usd: number } | { ok: false; error: string; daily?: DailyCap; busy?: boolean }> {
  const lines = [
    `Title: ${input.title}`,
    input.author && `Author: ${input.author}`,
    input.source && `Source: ${input.source}`,
    input.dek && `Summary: ${input.dek}`,
    input.excerpt && `Opening:\n${input.excerpt.slice(0, EXCERPT_CHARS)}`,
  ].filter(Boolean);
  const r = await completeJSON<{ fiction?: unknown; topic?: unknown; tags?: unknown; scene?: unknown }>({
    model: DEFAULT_MODEL,
    apiKey: opts.apiKey,
    tz: opts.tz,
    signal: opts.signal,
    maxTokens: 220,
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: lines.join("\n") },
    ],
  });
  if (!r.ok) return r;
  // Local add-on: small free models often tag a book "novel" or "science fiction" yet shelve it by subject; the tags win.
  const fictionTags = Array.isArray(r.data.tags) && r.data.tags.some((t) => typeof t === "string" && /(novels?|fiction|fantasy|sci-?fi|short stor(y|ies)|poetry|poems|epic poem|plays?|fairy tales?)/i.test(t));
  // The model is asked outright whether this is fiction, and that answer wins: an explicit "no" is never overridden.
  // Only when it gave no answer does an opening that reads as a story (long runs of dialogue) tip it to fiction.
  const said = r.data.fiction === true || r.data.fiction === "true";
  const denied = r.data.fiction === false || r.data.fiction === "false";
  const modelTopic = topicOf(r.data.topic);
  const story = Boolean(input.excerpt) && readsAsStory(input.excerpt!.slice(0, EXCERPT_CHARS));
  const looksLikeStory = story && !denied;
  const topic = said || fictionTags || looksLikeStory ? "fiction" : modelTopic;
  // Local add-on: an answer off the list is a failed sort, so the book is tried again later instead of stuck in Unsorted.
  if (topic === "unsorted") return { ok: false, error: "The model picked no topic from the list." };
  const scene = typeof r.data.scene === "string" ? r.data.scene.replace(/\s+/g, " ").trim().slice(0, 300) : undefined;
  return { ok: true, shelving: { topic, tags: cleanTags(r.data.tags, topic), scene: scene || undefined }, usd: r.usage.costUsd };
}
