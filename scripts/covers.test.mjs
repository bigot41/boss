// The cover's art director: which picture is chosen, and what a messy file name is tidied to.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { registerHooks } from "node:module";

registerHooks({
  resolve(s, c, n) {
    if (s.startsWith("@/")) s = pathToFileURL(path.join(process.cwd(), s.slice(2))).href;
    try {
      return n(s, c);
    } catch (e) {
      if (/^(\.\.?\/|file:)/.test(s) && !path.extname(s)) return n(s + ".ts", c);
      throw e;
    }
  },
});
const load = (f) => import(pathToFileURL(path.resolve(f)).href);
const { readBrief, coverPrompt } = await load("lib/paint.ts");
const { nameFrom, bylineOf } = await load("lib/book-name.ts");
const x = (o) => encodeURIComponent(JSON.stringify(o));

test("the first picture that can be painted without writing, hands or faces wins", () => {
  const b = readBrief('Sure! {"title":"The Lies of Locke Lamora","author":"Scott Lynch","pictures":[{"picture":"A single gold coin on dark velvet","colours":"gold"},{"picture":"A masked man\'s face up close","colours":"red"},{"picture":"A gondola under a tall green glass tower","colours":"green, black, gold"}]}');
  assert.equal(b.picture, "A gondola under a tall green glass tower");
  assert.equal(b.author, "Scott Lynch");
  assert.match(coverPrompt(b), /^A gondola under a tall green glass tower\. .*green, black, gold/);
});

test("with nothing clean on offer the best idea still goes through, and nonsense gives nothing", () => {
  assert.equal(readBrief('{"pictures":[{"picture":"A sealed letter"}]}').picture, "A sealed letter");
  for (const bad of ["", "no json", "{}", '{"pictures":"a boat"}', '{"pictures":[null,{}]}']) assert.equal(readBrief(bad), null);
});

test("an author stuck on the end of a title moves to where it belongs", () => {
  assert.deepEqual(nameFrom({ title: "The Foundation Trilogy Isaac Asimov" }, x({ title: "Foundation", author: "Isaac Asimov" })), { author: "Isaac Asimov", title: "The Foundation Trilogy" });
  assert.deepEqual(nameFrom({ title: "Augustus John Edward Williams" }, x({ title: "Augustus", author: "John Williams" })), { author: "John Williams", title: "Augustus" });
  assert.deepEqual(nameFrom({ title: "The Count of Monte Cristo" }, x({ title: "The Count of Monte Cristo", author: "Alexandre Dumas" })), { author: "Alexandre Dumas" });
});

test("a name the book already has is left alone, and so is a title that is only a name", () => {
  assert.deepEqual(nameFrom({ title: "Notes John Williams", author: "Me" }, x({ title: "Notes", author: "John Williams" })), {});
  assert.deepEqual(nameFrom({ title: "Isaac Asimov" }, x({ title: "Isaac Asimov", author: "Isaac Asimov" })), { author: "Isaac Asimov" });
  assert.deepEqual(nameFrom({ title: "A" }, x({ title: "A", author: "" })), {});
  assert.deepEqual(nameFrom({ title: "A" }, "%%%"), {});
  assert.deepEqual(nameFrom({ title: "A" }, null), {});
});

test("a file name is never shown as the author", () => {
  assert.equal(bylineOf({ title: "x", source: "_OceanofPDF.com_Augustus.pdf", origin: "pdf" }), "");
  assert.equal(bylineOf({ title: "x", source: "www.paulgraham.com" }), "paulgraham");
  assert.equal(bylineOf({ title: "x", author: "Dumas", source: "a.pdf" }), "Dumas");
});
