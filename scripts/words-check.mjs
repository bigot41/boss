// Checks the read-along timing helpers: node scripts/words-check.mjs [path to {text, words} json from a real Fish reply]
import fs from "node:fs";
import { alignStarts, decodeStarts, encodeStarts, estimateStarts, tokens, wordAt } from "../lib/words.ts";

let bad = 0;
const ok = (c, m) => {
  if (!c) {
    bad++;
    console.log("FAIL", m);
  }
};

// Estimator: monotonic, covers the span, short lead-in.
for (const [text, span] of [
  ["Hello there. This is a short test, with a comma.", 4],
  ["One.", 1],
  ["Dr. Smith went home; he slept — long, deeply, happily. Then: nothing! Really?", 12.5],
  ["a b c d e f g h i j k l m n o p q r s t u v w x y z", 8],
]) {
  const s = estimateStarts(text, span);
  ok(s.length === tokens(text).length, `count ${text}`);
  ok(s.every((v, i) => i === 0 || v >= s[i - 1]), `monotonic ${text}`);
  ok(s[0] >= 0 && s[0] < 0.15, `lead-in ${text} ${s[0]}`);
  ok(s.at(-1) < span, `last start inside span ${text}`);
  ok(s.at(-1) > span * 0.7 || s.length < 4, `last word starts late enough ${text} ${s.at(-1)} of ${span}`);
  ok(wordAt(s, 0) === 0 && wordAt(s, span) === s.length - 1 && wordAt(s, -1) === 0, `wordAt ends ${text}`);
}
// Pauses: a sentence end gives the next word a later start than a comma does.
{
  const a = estimateStarts("Aaaa bbbb, cccc dddd", 10);
  const b = estimateStarts("Aaaa bbbb. Cccc dddd", 10);
  ok(b[2] - b[1] > a[2] - a[1], "full stop pauses longer than comma");
}
// Header round trip.
{
  const s = [0, 0.32, 1.28, 50.1];
  const d = decodeStarts(encodeStarts(s));
  ok(d && d.length === 4 && Math.abs(d[3] - 5010) < 1, "encode/decode");
  ok(decodeStarts("1,x") === null && decodeStarts("") === null, "decode rejects junk");
}
// A number read as many words must not wreck the rest of the clip.
{
  const text = "He paid 1,234,567,890 dollars for it, then the king left at once and never came back.";
  const spoken = "He paid one billion two hundred thirty four million five hundred sixty seven thousand eight hundred ninety dollars for it then the king left at once and never came back".split(" ");
  const api = spoken.map((w, i) => ({ text: w, start: i * 0.3 }));
  const s = alignStarts(text, api);
  const toks = tokens(text);
  const k = toks.findIndex((t) => text.slice(t.s, t.e) === "king");
  const spokenK = spoken.indexOf("king");
  ok(!!s && s.length === toks.length, "number: aligned");
  ok(!!s && Math.abs(s[k] - spokenK * 0.3) < 0.01, `number: king lands on its own time (${s?.[k]} vs ${spokenK * 0.3})`);
  ok(!!s && Math.abs(s.at(-1) - (spoken.length - 1) * 0.3) < 0.01, "number: last word lands on its own time");
}
// Alignment against awkward voice output.
{
  const text = "Costs $5.50 in 1984, i.e. Dr. Smith's 3rd visit — really.";
  const api = [
    { text: "Costs", start: 0.1 },
    { text: "5.50", start: 0.6 },
    { text: "in", start: 1.2 },
    { text: "nineteen", start: 1.4 },
    { text: "eighty", start: 1.7 },
    { text: "four", start: 2.0 },
    { text: "i.e", start: 2.4 },
    { text: "Dr", start: 3.0 },
    { text: "Smith's", start: 3.3 },
    { text: "3rd", start: 3.8 },
    { text: "visit", start: 4.1 },
    { text: "really", start: 4.6 },
  ];
  const a = alignStarts(text, api);
  ok(a && a.length === tokens(text).length, "align count");
  ok(a && a.every((v, i) => i === 0 || v >= a[i - 1]), "align monotonic");
  ok(a && a[0] === 0.1 && a[a.length - 1] === 4.6, "align ends");
  ok(alignStarts("alpha beta gamma delta", [{ text: "zzz", start: 0 }]) === null, "align rejects a poor match");
}
// Real Fish reply (if given): the alignment must be 1:1, and the estimate's drift is reported.
const file = process.argv[2];
if (file && fs.existsSync(file)) {
  const { text, words } = JSON.parse(fs.readFileSync(file, "utf8"));
  const real = alignStarts(text, words);
  ok(real && real.length === tokens(text).length, "real: aligned");
  const span = Number(process.argv[3] ?? words.at(-1).end + 0.7);
  const est = estimateStarts(text, span);
  const err = est.map((v, i) => v - real[i]);
  const rms = Math.sqrt(err.reduce((a, b) => a + b * b, 0) / err.length);
  const max = Math.max(...err.map(Math.abs));
  // How many words off is the estimate at each real word start?
  const off = real.map((t, i) => Math.abs(wordAt(est, t) - i));
  console.log(`real clip: ${tokens(text).length} words over ${span.toFixed(1)} s; estimate error rms ${rms.toFixed(2)} s, worst ${max.toFixed(2)} s, up to ${Math.max(...off)} words off (mean ${(off.reduce((a, b) => a + b, 0) / off.length).toFixed(1)})`);
}
console.log(bad ? `${bad} FAILED` : "all passed");
process.exit(bad ? 1 : 0);
