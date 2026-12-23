// Boss used to be called Gloss. These names are where people's books, notes and audio already live:
// renaming one hides that data (or signs agents out). Change the visible name, never these.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = ["app", "components", "lib", "android/app/src/main"].flatMap((d) =>
  readdirSync(path.join(root, d), { recursive: true })
    .filter((f) => /\.(ts|tsx|java|kt|xml)$/.test(f))
    .map((f) => readFileSync(path.join(root, d, f), "utf8")),
);
files.push(readFileSync(path.join(root, "capacitor.config.ts"), "utf8"));
const code = files.join("\n");

const NAMES = [
  // localStorage
  '"gloss:v1"', '"gloss:progress"', '"gloss:settings"', '"gloss:library"', '"gloss:doc:"', '"gloss:hinted"', "gloss:sync:", "gloss:fmt:", '"gloss:shelf"', '"gloss-notes"',
  // IndexedDB
  '"gloss"', '"gloss-audio"', '"gloss-covers"',
  // account and Drive
  "gloss-agent:", "gloss_drive_state",
  // Android
  "app.gloss.reader", "GlossAudio",
  // settings on the server
  "GLOSS_OWNER_IDS", "GLOSS_DAILY_USD",
];
for (const n of NAMES) test(`stored name kept: ${n}`, () => assert.ok(code.includes(n), `${n} is gone: saved data under it would be lost`));

test("the Drive folder keeps its name", () => {
  const drive = readFileSync(path.join(root, "lib/drive-server.ts"), "utf8");
  assert.match(drive, /["'`]Gloss["'`]/);
});
