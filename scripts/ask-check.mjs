// Real-prompt check of the reader's ask feature against OpenRouter.
// Usage: node scripts/ask-check.mjs <book.json> "<question>" [length] [promptsModule]
// Key is read from .env.local and never printed. Needs Node 22.6+ (type stripping).
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

// Let extensionless relative imports in lib/*.ts resolve to .ts.
register("data:text/javascript," + encodeURIComponent(`
export async function resolve(s, c, next) {
  try { return await next(s, c); } catch (e) {
    if (s.startsWith(".") && !/\\.\\w+$/.test(s)) return next(s + ".ts", c);
    throw e;
  }
}`));

const [book, question, length = "normal", promptsPath = "lib/prompts.ts"] = process.argv.slice(2);
const env = Object.fromEntries(readFileSync(".env.local", "utf8").split(/\r?\n/).map((l) => l.match(/^\s*([A-Z_]+)\s*=\s*(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^["']|["']$/g, "")]));
const key = env.OPENROUTER_API_KEY;
if (!key) throw new Error("OPENROUTER_API_KEY missing in .env.local");

const here = pathToFileURL(process.cwd() + "/").href;
const { buildMessages } = await import(new URL(promptsPath, here).href);
const { indexArticle, docPayload } = await import(new URL("lib/doc.ts", here).href);
const { bestFreeModels } = await import(new URL("lib/free-models.ts", here).href);

const ix = indexArticle(JSON.parse(readFileSync(book, "utf8")));
const hit = [...ix.numbers].find(([id]) => /supernumerary/i.test(ix.texts.get(id) ?? ""));
if (!hit) throw new Error("no paragraph contains 'supernumerary'");
const [focusId, at] = hit;
const doc = docPayload(ix, focusId);
console.error(`focus paragraph: ${at}; doc paras ${doc.paras.length}${doc.partial ? " (windowed)" : ""}`);

const messages = buildMessages(doc, { action: "ask", at, question }, [], length);
const maxTokens = Number(env.MAX_TOKENS_OVERRIDE) || { short: 1200, normal: 2500, long: 4000 }[length];
const maxOld = process.env.MAX_TOKENS ? Number(process.env.MAX_TOKENS) : maxTokens;
const models = await bestFreeModels();
const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "HTTP-Referer": "http://localhost:3100", "X-Title": "Gloss" },
  body: JSON.stringify({ models, reasoning: { enabled: false }, usage: { include: true }, temperature: 0.4, max_tokens: maxOld, messages }),
});
const j = await res.json();
const text = j.choices?.[0]?.message?.content ?? JSON.stringify(j).slice(0, 500);
console.log(`model: ${j.model}\nfinish: ${j.choices?.[0]?.finish_reason}  completion_tokens: ${j.usage?.completion_tokens}  max_tokens: ${maxOld}\nwords: ${text.split(/\s+/).filter(Boolean).length}\n\n${text}`);
