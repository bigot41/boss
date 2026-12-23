/**
 * Pure sleep-timer logic, 5-minute discrete ticks, perceptual 30-second fade-out,
 * wall-clock lockscreen evaluation, and persistence (zero Next/React-DOM deps at core).
 */

import { useSyncExternalStore } from "react";

export const SLEEP_MIN = 5;
export const SLEEP_MAX = 120;
export const SLEEP_STEP = 5;
export const SLEEP_DEFAULT_MINUTES = 30;
export const SLEEP_FADE_MS = 30_000;
export const SLEEP_STORAGE_KEY = "gloss:sleep-last";

/**
 * The timer is exactly one of these. Time is an absolute `endsAt` (so a throttled interval or a
 * screen-off gap cannot drift it); pausing freezes `remainingMs` and resuming sets a new `endsAt`.
 * `chapter.anchor` is the block id that starts the NEXT chapter (stable across replans), or null
 * when not yet known / there is no later chapter.
 * `remainingMs` / `volume` in the running kinds are display snapshots refreshed by `evaluate`.
 */
export type SleepTimer =
  | { kind: "off" }
  | { kind: "timed"; endsAt: number; totalMs: number; remainingMs: number }
  | { kind: "fading"; endsAt: number; totalMs: number; remainingMs: number; volume: number }
  | { kind: "timed-paused"; totalMs: number; remainingMs: number }
  | { kind: "chapter"; anchor: string | null };

export type SleepState = SleepTimer & { lastMinutes: number; lastPref: "duration" | "chapter" };

export type SleepEval = {
  active: boolean;
  expired: boolean;
  fading: boolean;
  volume: number;
  remainingMs: number;
};

/** Minutes a running or paused countdown was set for (0 when none). */
export const timerMinutes = (s: SleepTimer): number =>
  s.kind === "timed" || s.kind === "fading" || s.kind === "timed-paused" ? Math.round(s.totalMs / 60_000) : 0;

export function snapSleepMinutes(minutes: number): number {
  if (!Number.isFinite(minutes)) return SLEEP_DEFAULT_MINUTES;
  const clamped = Math.min(SLEEP_MAX, Math.max(SLEEP_MIN, minutes));
  const stepped = Math.round(clamped / SLEEP_STEP) * SLEEP_STEP;
  return Math.min(SLEEP_MAX, Math.max(SLEEP_MIN, stepped));
}

export const isMajorTick = (minutes: number): boolean => minutes % 15 === 0;

/**
 * Perceptual exponential fade over the final `fadeMs` (default 30s) before pause,
 * avoiding an abrupt volume drop at the moment sleep sets in.
 */
export function fadeVolume(remainingMs: number, fadeMs = SLEEP_FADE_MS): number {
  if (remainingMs >= fadeMs) return 1;
  if (remainingMs <= 0) return 0;
  return Number(Math.pow(remainingMs / fadeMs, 2.2).toFixed(4));
}

export function formatSleepDuration(minutes: number): string {
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `${h} hr` : `${h}h ${rem}m`;
}

export function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const mm = String(mins).padStart(hrs > 0 ? 2 : 1, "0");
  const ss = String(secs).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

export type ChapterClip = { block: string; chapterBoundary?: "h2" | "h3" };

const isChapterStart = (c: ChapterClip | undefined, hasH2: boolean): boolean =>
  !!c?.chapterBoundary && c.chapterBoundary === (hasH2 ? "h2" : "h3");

/** Block id of the first chapter start after clip `idx`, or null when this is the last chapter. */
export function nextChapterAnchor(clips: ChapterClip[], idx: number, hasH2: boolean): string | null {
  for (let i = Math.max(0, idx) + 1; i < clips.length; i++) if (isChapterStart(clips[i], hasH2)) return clips[i].block;
  return null;
}

/** Index of the clip that starts the chapter after the anchor (stop before entering it), or -1. Clip 0 never counts: nothing precedes it. */
export function chapterStopIndex(clips: ChapterClip[], anchor: string | null, hasH2: boolean): number {
  if (!anchor) return -1;
  const i = clips.findIndex((c) => c.block === anchor && isChapterStart(c, hasH2));
  return i > 0 ? i : -1;
}

type PersistedPref = { lastMinutes: number; lastPref: "duration" | "chapter" };

export type StorageLike = {
  getItem: (k: string) => string | null;
  setItem: (k: string, v: string) => void;
};

function readPref(storage?: StorageLike | null): PersistedPref {
  try {
    const raw = storage?.getItem(SLEEP_STORAGE_KEY);
    if (!raw) return { lastMinutes: SLEEP_DEFAULT_MINUTES, lastPref: "duration" };
    const parsed = JSON.parse(raw) as Partial<PersistedPref>;
    return {
      lastMinutes: snapSleepMinutes(Number(parsed.lastMinutes ?? SLEEP_DEFAULT_MINUTES)),
      lastPref: parsed.lastPref === "chapter" ? "chapter" : "duration",
    };
  } catch {
    return { lastMinutes: SLEEP_DEFAULT_MINUTES, lastPref: "duration" };
  }
}

function writePref(pref: PersistedPref, storage?: StorageLike | null) {
  try {
    storage?.setItem(SLEEP_STORAGE_KEY, JSON.stringify(pref));
  } catch {}
}

export function createSleepTimerController(opts: {
  storage?: StorageLike | null;
  now?: () => number;
} = {}) {
  const getStorage = (): StorageLike | null =>
    opts.storage !== undefined ? opts.storage : typeof localStorage !== "undefined" ? localStorage : null;
  const nowFn = opts.now ?? (() => Date.now());

  const init = readPref(getStorage());
  let state: SleepState = { kind: "off", lastMinutes: init.lastMinutes, lastPref: init.lastPref };

  const listeners = new Set<() => void>();
  const emit = () => {
    for (const l of listeners) l();
  };
  const set = (t: SleepTimer, pref?: Partial<PersistedPref>) => {
    const next = { lastMinutes: state.lastMinutes, lastPref: state.lastPref, ...pref };
    if (pref) writePref(next, getStorage());
    state = { ...t, ...next };
    emit();
  };
  const fadeLen = (totalMs: number) => Math.min(SLEEP_FADE_MS, totalMs * 0.45);
  const startTimed = (totalMs: number, remainingMs: number, now: number, pref?: Partial<PersistedPref>) =>
    set({ kind: "timed", endsAt: now + remainingMs, totalMs, remainingMs }, pref);

  const evaluate = (now = nowFn()): SleepEval => {
    if (state.kind === "off") return { active: false, expired: false, fading: false, volume: 1, remainingMs: 0 };
    if (state.kind === "chapter") return { active: true, expired: false, fading: false, volume: 1, remainingMs: 0 };
    if (state.kind === "timed-paused") {
      const vol = fadeVolume(state.remainingMs, fadeLen(state.totalMs));
      return { active: true, expired: false, fading: vol < 1, volume: vol, remainingMs: state.remainingMs };
    }
    const rem = Math.max(0, state.endsAt - now);
    const fl = fadeLen(state.totalMs);
    const vol = fadeVolume(rem, fl);
    const fading = rem < fl;
    const prevVol = state.kind === "fading" ? state.volume : 1;
    if (Math.abs(state.remainingMs - rem) >= 250 || (state.kind === "fading") !== fading || Math.abs(prevVol - vol) >= 0.015 || rem === 0) {
      const { endsAt, totalMs } = state;
      set(
        fading
          ? { kind: "fading", endsAt, totalMs, remainingMs: rem, volume: vol }
          : { kind: "timed", endsAt, totalMs, remainingMs: rem }
      );
    }
    return { active: rem > 0, expired: rem <= 0, fading, volume: vol, remainingMs: rem };
  };

  return {
    getState: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    startDuration: (minutes: number, now = nowFn()) => {
      const snapped = snapSleepMinutes(minutes);
      const ms = snapped * 60_000;
      startTimed(ms, ms, now, { lastMinutes: snapped, lastPref: "duration" });
    },
    /** `anchor`: block id starting the next chapter (see `nextChapterAnchor`); null if unknown yet. */
    startEndOfChapter: (anchor: string | null) => set({ kind: "chapter", anchor }, { lastPref: "chapter" }),
    /** After a replan: change the anchor of a running end-of-chapter timer. */
    setAnchor: (anchor: string | null) => {
      if (state.kind === "chapter" && state.anchor !== anchor) set({ kind: "chapter", anchor });
    },
    extend: (minutes: number, now = nowFn()) => {
      const add = Math.max(1, minutes) * 60_000;
      const rem =
        state.kind === "timed" || state.kind === "fading"
          ? Math.max(0, state.endsAt - now)
          : state.kind === "timed-paused"
            ? state.remainingMs
            : 0;
      const total = state.kind === "off" || state.kind === "chapter" ? add : Math.max(state.totalMs, rem + add);
      if (state.kind === "timed-paused") set({ kind: "timed-paused", totalMs: total, remainingMs: rem + add });
      else startTimed(total, rem + add, now);
    },
    /** Playback stopped or paused: freeze the countdown. */
    pause: (now = nowFn()) => {
      if (state.kind !== "timed" && state.kind !== "fading") return;
      set({ kind: "timed-paused", totalMs: state.totalMs, remainingMs: Math.max(0, state.endsAt - now) });
    },
    /** Playback running again: the countdown continues from where it froze. */
    resume: (now = nowFn()) => {
      if (state.kind !== "timed-paused") return;
      startTimed(state.totalMs, state.remainingMs, now);
      evaluate(now);
    },
    cancel: () => {
      if (state.kind !== "off") set({ kind: "off" });
    },
    evaluate,
  };
}

export const sleepTimer = createSleepTimerController();

export function useSleepTimer(): SleepState {
  return useSyncExternalStore(sleepTimer.subscribe, sleepTimer.getState, sleepTimer.getState);
}
