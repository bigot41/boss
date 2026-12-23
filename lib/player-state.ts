/**
 * What the player is doing, and the only ways it may change. The audio element, the network, the sleep timer and the
 * reader's taps all send events here; one that makes no sense where the player stands is dropped. That is what stops
 * a late "paused" from hiding an error, or a late "playing" from bringing back a player that was closed.
 */

export type Status =
  | "idle"
  /** Getting the voice for this passage. */
  | "loading"
  /** Read to the end of what has loaded; the rest of the book is on its way. */
  | "waiting"
  | "playing"
  | "paused"
  | "error";

export type PlayerEvent =
  /** Start, retry, or move to a passage that isn't here yet. */
  | "load"
  /** The voice ran dry mid-way. */
  | "stall"
  | "wait"
  /** Sound is coming out. */
  | "play"
  | "pause"
  | "fail"
  | "stop";

const NEXT: Record<Status, Partial<Record<PlayerEvent, Status>>> = {
  idle: { load: "loading", fail: "error", stop: "idle" },
  loading: { load: "loading", wait: "waiting", play: "playing", pause: "paused", fail: "error", stop: "idle" },
  waiting: { load: "loading", wait: "waiting", play: "playing", pause: "paused", fail: "error", stop: "idle" },
  playing: { load: "loading", stall: "loading", wait: "waiting", play: "playing", pause: "paused", fail: "error", stop: "idle" },
  paused: { load: "loading", wait: "waiting", play: "playing", pause: "paused", fail: "error", stop: "idle" },
  error: { load: "loading", fail: "error", stop: "idle" },
};

/** Where `event` leads from `status`, or null when it means nothing there. */
export const step = (status: Status, event: PlayerEvent): Status | null => NEXT[status][event] ?? null;

/** The reader expects to hear it: playing, or about to. */
export const isReading = (s: Status) => s === "playing" || s === "loading" || s === "waiting";

/** What went wrong, in words the reader can act on. */
export function failText(err: unknown, online: boolean): string {
  if (!online) return "No internet, and this part isn't saved here.";
  const said = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  // A browser's own wording ("Failed to fetch") says nothing useful.
  if (!said || err instanceof TypeError || (typeof DOMException !== "undefined" && err instanceof DOMException)) return "The voice didn't answer.";
  return said;
}
