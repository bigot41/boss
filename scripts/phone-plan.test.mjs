/** What gets cleared when the phone is full, and when big files may come down. */
import assert from "node:assert/strict";
import test from "node:test";
import { bigFilesOk, clearOrder, voiceIn, sizeText } from "../lib/phone-plan.ts";

const t = { old: { clips: 1, bytes: 40 }, mid: { clips: 1, bytes: 40 }, now: { clips: 1, bytes: 40 } };
const at = { old: 1, mid: 2, now: 3 };
const opts = (backed, keep = "now") => ({ readAt: (b) => at[b], backed: (b) => backed.includes(b), keep });

test("audio with a copy in Drive goes first, then the longest unread", () => {
  assert.deepEqual(clearOrder(t, 10, opts(["mid"])), ["mid"]);
  assert.deepEqual(clearOrder(t, 10, opts([])), ["old"]);
  assert.deepEqual(clearOrder(t, 60, opts([])), ["old", "mid"]);
});
test("the current book's audio goes last", () => assert.deepEqual(clearOrder(t, 1000, opts(["now"])), ["old", "mid", "now"]));
test("nothing to clear is fine", () => assert.deepEqual(clearOrder({}, 10, opts([])), []));
test("mobile data waits, unless allowed; data saver always waits", () => {
  assert.equal(bigFilesOk({ online: true, type: "cellular" }, true), false);
  assert.equal(bigFilesOk({ online: true, type: "cellular" }, false), true);
  assert.equal(bigFilesOk({ online: true, type: "wifi" }, true), true);
  assert.equal(bigFilesOk({ online: true }, true), true);
  assert.equal(bigFilesOk({ online: true, type: "wifi", saveData: true }, false), false);
  assert.equal(bigFilesOk({ online: false, type: "wifi" }, false), false);
});
test("the picked voice wins when Drive has it, else the commonest", () => {
  const keys = ["b|fish:a|1", "b|heygen:c|2", "b|heygen:c|3"];
  assert.equal(voiceIn(keys, "fish:a"), "fish:a");
  assert.equal(voiceIn(keys, "edge:z"), "heygen:c");
  assert.equal(voiceIn([], null), null);
});
test("sizes read plainly", () => assert.deepEqual([5e5, 500 * 1048576, 2000 * 1048576].map(sizeText), ["0.5 MB", "500 MB", "2.0 GB"]));
