import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { INKS, inkFor, inkOf } from "../lib/book-color.ts";

const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

for (const { name, bg, fg } of INKS) test(`text on ${name} is readable`, () => assert.ok(ratio(rgb(bg), rgb(fg)) >= 5.4, ratio(rgb(bg), rgb(fg)).toFixed(2)));

// The reading themes, read out of the stylesheet that ships.
const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const block = (sel) => Object.fromEntries([...css.slice(css.indexOf(sel)).split("}")[0].matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
const pens = ["vermilion", "cobalt", "moss", "graphite"].map((p) => [p, block(`[data-pen="${p}"]`)]);
for (const theme of ["paper", "sepia", "snow", "night", "ink"]) {
  const t = block(`[data-theme="${theme}"]`);
  const dark = theme === "night" || theme === "ink";
  test(`${theme}: text and pens are readable`, () => {
    for (const ground of ["bg", "bg-raised", "bg-sunk"]) {
      for (const text of ["ink", "ink-2", "ink-3"]) assert.ok(ratio(rgb(t[ground]), rgb(t[text])) >= 4.5, `${text} on ${ground}: ${ratio(rgb(t[ground]), rgb(t[text])).toFixed(2)}`);
    }
    for (const [name, p] of pens) {
      const pen = p[dark ? "pen-d" : "pen-l"];
      assert.ok(ratio(rgb(t.bg), rgb(p[dark ? "pen-d-text" : "pen-l-text"])) >= 4.5, `${name} text`);
      assert.ok(ratio(rgb(pen), dark ? rgb(t["rubric-fg"]) : [255, 255, 255]) >= 4.5, `${name} button ${ratio(rgb(pen), dark ? rgb(t["rubric-fg"]) : [255, 255, 255]).toFixed(2)}`);
    }
  });
}

test("a picture picks the ink nearest its vivid part", () => {
  const px = (r, g, b, n) => Array.from({ length: n }, () => [r, g, b, 255]).flat();
  assert.equal(INKS[inkOf([...px(120, 120, 120, 90), ...px(200, 60, 40, 10)])].name, "vermilion");
  assert.equal(INKS[inkOf(px(20, 60, 160, 10))].name, "cobalt");
  assert.equal(inkOf(px(90, 90, 90, 10)), null);
});
test("a book without a cover always gets the same ink", () => assert.equal(inkFor("walden").bg, inkFor("walden").bg));
