import assert from "node:assert/strict";
import path from "node:path";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (e) {
      if (/^\.\.?\//.test(spec) && !path.extname(spec)) return next(spec + ".ts", ctx);
      throw e;
    }
  },
});

const {
  createSleepTimerController,
  fadeVolume,
  formatCountdown,
  formatSleepDuration,
  isMajorTick,
  chapterStopIndex,
  nextChapterAnchor,
  SLEEP_STORAGE_KEY,
  snapSleepMinutes,
} = await import(pathToFileURL(path.join(root, "lib/sleep-timer.ts")).href);

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, v),
  };
}

test("5-minute snapping, major ticks, and formatting", () => {
  assert.equal(snapSleepMinutes(2), 5);
  assert.equal(snapSleepMinutes(7), 5);
  assert.equal(snapSleepMinutes(8), 10);
  assert.equal(snapSleepMinutes(33), 35);
  assert.equal(snapSleepMinutes(150), 120);
  assert.equal(isMajorTick(15), true);
  assert.equal(isMajorTick(20), false);
  assert.equal(isMajorTick(60), true);
  assert.equal(formatSleepDuration(35), "35 min");
  assert.equal(formatSleepDuration(90), "1h 30m");
  assert.equal(formatCountdown(90_000), "1:30");
  assert.equal(formatCountdown(3_661_000), "1:01:01");
});

test("fadeVolume provides smooth monotonic fade over final 30s", () => {
  assert.equal(fadeVolume(45_000), 1);
  assert.equal(fadeVolume(30_000), 1);
  const v20 = fadeVolume(20_000);
  const v10 = fadeVolume(10_000);
  const v02 = fadeVolume(2_000);
  assert.ok(v20 < 1 && v20 > v10);
  assert.ok(v10 > v02);
  assert.ok(v02 > 0 && v02 < 0.05);
  assert.equal(fadeVolume(0), 0);
  assert.equal(fadeVolume(-500), 0);
});

const MIN = 60_000;
const mk = (t0 = 1_000_000) => {
  const clock = { now: t0 };
  const store = memoryStorage();
  return { clock, store, ctl: createSleepTimerController({ storage: store, now: () => clock.now }) };
};

test("absolute deadline survives a screen-off jump, fades, expires, and persists the last choice", () => {
  const { clock, store, ctl } = mk();
  assert.equal(ctl.getState().kind, "off");
  assert.equal(ctl.getState().lastMinutes, 30);
  ctl.startDuration(25);
  assert.equal(ctl.getState().kind, "timed");
  assert.equal(ctl.getState().endsAt, clock.now + 25 * MIN);
  assert.equal(JSON.parse(store.getItem(SLEEP_STORAGE_KEY)).lastMinutes, 25);

  clock.now += 25 * MIN - 15_000; // no ticks in between: the interval was throttled
  const mid = ctl.evaluate();
  assert.equal(mid.expired, false);
  assert.equal(mid.fading, true);
  assert.equal(ctl.getState().kind, "fading");
  assert.ok(mid.volume > 0.1 && mid.volume < 0.35);

  ctl.extend(5);
  assert.equal(ctl.evaluate().fading, false);
  assert.equal(ctl.getState().kind, "timed");

  clock.now += 10 * MIN;
  const done = ctl.evaluate();
  assert.equal(done.expired, true);
  assert.equal(done.volume, 0);

  assert.equal(createSleepTimerController({ storage: store, now: () => clock.now }).getState().lastMinutes, 25);
});

test("pause freezes the countdown, resume continues from the same remaining time", () => {
  const { clock, ctl } = mk();
  ctl.startDuration(30);
  clock.now += 10 * MIN;
  ctl.pause();
  assert.equal(ctl.getState().kind, "timed-paused");
  assert.equal(ctl.getState().remainingMs, 20 * MIN);
  clock.now += 3 * 60 * MIN; // hours pass while paused
  const ev = ctl.evaluate();
  assert.equal(ev.expired, false);
  assert.equal(ev.remainingMs, 20 * MIN);
  ctl.resume();
  assert.equal(ctl.getState().kind, "timed");
  assert.equal(ctl.getState().endsAt, clock.now + 20 * MIN);
  clock.now += 20 * MIN;
  assert.equal(ctl.evaluate().expired, true);
});

test("pausing inside the fade keeps it, and pause/resume are no-ops when they do not apply", () => {
  const { clock, ctl } = mk();
  ctl.resume();
  ctl.pause();
  assert.equal(ctl.getState().kind, "off");
  ctl.startDuration(5);
  clock.now += 5 * MIN - 10_000;
  ctl.evaluate();
  ctl.pause();
  assert.equal(ctl.getState().remainingMs, 10_000);
  clock.now += 99_000;
  ctl.resume();
  assert.equal(ctl.getState().kind, "fading");
  assert.equal(ctl.evaluate().expired, false);
});

test("cancel returns to off from every kind", () => {
  const { ctl } = mk();
  ctl.startDuration(10);
  ctl.cancel();
  assert.equal(ctl.getState().kind, "off");
  ctl.startDuration(10);
  ctl.pause();
  ctl.cancel();
  assert.equal(ctl.getState().kind, "off");
  ctl.startEndOfChapter("h2-3");
  assert.equal(ctl.getState().kind, "chapter");
  ctl.cancel();
  assert.equal(ctl.getState().kind, "off");
  assert.equal(ctl.evaluate().active, false);
});

test("slider drag is the caller's job: one start, one deadline", () => {
  const { clock, ctl } = mk();
  let emits = 0;
  ctl.subscribe(() => emits++);
  ctl.startDuration(40);
  assert.equal(emits, 1);
  assert.equal(ctl.getState().endsAt, clock.now + 40 * MIN);
});

const clip = (block, chapterBoundary) => ({ block, ...(chapterBoundary ? { chapterBoundary } : {}) });
const book = [clip("intro"), clip("body1"), clip("c2", "h2"), clip("x"), clip("c3", "h2"), clip("y")];

test("chapter anchor: next chapter start, h2 vs h3 books, never clip 0", () => {
  assert.equal(nextChapterAnchor(book, 0, true), "c2");
  assert.equal(nextChapterAnchor(book, 2, true), "c3");
  assert.equal(nextChapterAnchor(book, 4, true), null);
  assert.equal(nextChapterAnchor([clip("a"), clip("b", "h3"), clip("c", "h2")], 0, false), "b");
  assert.equal(nextChapterAnchor([clip("a"), clip("b", "h3"), clip("c", "h2")], 0, true), "c");
  assert.equal(chapterStopIndex(book, "c2", true), 2);
  assert.equal(chapterStopIndex(book, null, true), -1);
  assert.equal(chapterStopIndex(book, "intro", true), -1);
  assert.equal(chapterStopIndex(book, "x", true), -1);
});

test("after any replan the anchor is recomputed from the new position (never an old one still ahead)", () => {
  const { ctl } = mk();
  ctl.startEndOfChapter(nextChapterAnchor(book, 3, true)); // listening in chapter 2
  assert.equal(ctl.getState().anchor, "c3");

  // Jump back to the start: the plan is the whole book, the stop is the end of the chapter being read.
  ctl.setAnchor(nextChapterAnchor(book, 0, true));
  assert.equal(ctl.getState().anchor, "c2");
  // Seek into chapter 2: plan is a suffix, indexes shift.
  const seek = book.slice(2);
  ctl.setAnchor(nextChapterAnchor(seek, 0, true));
  assert.equal(ctl.getState().anchor, "c3");
  assert.equal(chapterStopIndex(seek, "c3", true), 2);
  // Last chapter: nothing ahead.
  ctl.setAnchor(nextChapterAnchor(book.slice(4), 0, true));
  assert.equal(ctl.getState().anchor, null);

  ctl.cancel();
  ctl.setAnchor("zzz");
  assert.equal(ctl.getState().kind, "off");
});
