// Run: node --test "scripts/*.test.mjs"
import test from "node:test";
import assert from "node:assert/strict";
import { alignByPauses, FRAME } from "../lib/align.ts";
import { tokens } from "../lib/words.ts";

// A made-up reading: each sentence at its own pace (slow, fast...), quiet after full stops and paragraphs,
// a short breath at some commas. A plain length-based estimate drifts by seconds here.
const text =
  "'Very well,' Morrel said, turning away. The count looked at him for a long time.\n\n" +
  "Nobody spoke. Outside, the carriages rolled past and the evening came down over Paris. " +
  "'You will do nothing,' the count said at last, 'until I return.' Morrel nodded slowly.\n\n" +
  "It was the hardest promise of his life, and he knew it.";
function reading() {
  const toks = tokens(text);
  const paces = [0.05, 0.08, 0.045, 0.07, 0.09, 0.05, 0.065, 0.075];
  const frames = [];
  const starts = [];
  let sentence = 0;
  const quiet = (sec) => { for (let i = 0; i < Math.round(sec / FRAME); i++) frames.push(-85); };
  quiet(0.3);
  toks.forEach((t, i) => {
    starts.push(frames.length * FRAME);
    const w = text.slice(t.s, t.e);
    const letters = w.replace(/[^\p{L}]/gu, "").length;
    for (let f = 0; f < Math.round((letters * paces[sentence % paces.length]) / FRAME) + 3; f++) frames.push(-18);
    const gap = i + 1 < toks.length ? text.slice(t.e, toks[i + 1].s) : "";
    if (gap.includes("\n")) { quiet(0.9); sentence++; }
    else if (/[.!?]['"]?$/.test(w)) { quiet(0.55); sentence++; }
    else if (/,'?$/.test(w) && i % 2) quiet(0.18);
  });
  quiet(0.4);
  return { env: Float32Array.from(frames), starts, toks };
}
const sentenceStarts = (toks) => toks.map((t, i) => i).filter((i) => i === 0 || /[.!?]['"]?$/.test(text.slice(toks[i - 1].s, toks[i - 1].e)));

test("sentence starts are found from the pauses, though the pace changes", () => {
  const { env, starts, toks } = reading();
  const got = alignByPauses(text, env);
  assert.ok(got);
  assert.equal(got.length, toks.length);
  for (const i of sentenceStarts(toks)) assert.ok(Math.abs(got[i] - starts[i]) < 0.06, `sentence at word ${i}: ${got[i]} vs ${starts[i]}`);
});

test("audio still arriving: the part heard lines up, the rest follows on", () => {
  const { env, starts, toks } = reading();
  const half = env.slice(0, Math.floor(env.length / 2));
  const got = alignByPauses(text, half, { rate: 0.062 });
  assert.ok(got);
  assert.equal(got.length, toks.length);
  const heard = (half.length * FRAME) - 1;
  for (const i of sentenceStarts(toks)) if (starts[i] < heard) assert.ok(Math.abs(got[i] - starts[i]) < 0.06, `sentence at word ${i}: ${got[i]} vs ${starts[i]}`);
  for (let i = 1; i < got.length; i++) assert.ok(got[i] >= got[i - 1]);
});

test("audio that isn't this text (no pauses) gives null, so the estimate stays", () => {
  assert.equal(alignByPauses(text, new Float32Array(3000).fill(-18)), null);
});
