/** The player's states: what each event does, and which ones are dropped. */
import assert from "node:assert/strict";
import test from "node:test";
import { failText, isReading, step } from "../lib/player-state.ts";

const run = (from, ...events) => events.reduce((s, e) => step(s, e) ?? s, from);

test("start, play, pause, play, end", () => {
  assert.equal(run("idle", "load"), "loading");
  assert.equal(run("idle", "load", "play"), "playing");
  assert.equal(run("idle", "load", "play", "pause"), "paused");
  assert.equal(run("idle", "load", "play", "pause", "play", "stop"), "idle");
});
test("running dry goes back to loading, but only while playing", () => {
  assert.equal(run("playing", "stall"), "loading");
  assert.equal(run("paused", "stall"), "paused");
  assert.equal(run("error", "stall"), "error");
});
test("the rest of the book is still coming", () => {
  assert.equal(run("playing", "wait"), "waiting");
  assert.equal(run("playing", "wait", "play"), "playing");
  assert.equal(run("playing", "wait", "pause", "wait"), "waiting");
});
test("pausing while it loads holds", () => assert.equal(run("idle", "load", "pause", "stall"), "paused"));
test("an error stays until the reader retries or closes", () => {
  assert.equal(run("playing", "fail", "pause", "play", "stall", "wait"), "error");
  assert.equal(run("playing", "fail", "load"), "loading");
  assert.equal(run("playing", "fail", "stop"), "idle");
});
test("a closed player is not brought back by late audio events", () => assert.equal(run("playing", "stop", "play", "pause", "stall", "wait"), "idle"));
test("the sleep countdown runs only while it is reading", () => assert.deepEqual(["idle", "loading", "waiting", "playing", "paused", "error"].filter(isReading), ["loading", "waiting", "playing"]));
test("errors say something useful", () => {
  assert.equal(failText(new TypeError("Failed to fetch"), true), "The voice didn't answer.");
  assert.match(failText(new TypeError("Failed to fetch"), false), /No internet/);
  assert.equal(failText(new Error("The voice took too long to answer."), true), "The voice took too long to answer.");
  assert.equal(failText(undefined, true), "The voice didn't answer.");
});
