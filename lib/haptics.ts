"use client";

import { native } from "./native";

export type HapticKind = "tick" | "major" | "confirm";

export function hapticFeedback(kind: HapticKind = "tick"): void {
  if (typeof window === "undefined") return;
  const plugin = native();
  if (plugin?.haptic) {
    plugin.haptic({ kind }).catch(() => {});
    return;
  }
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate(kind === "confirm" ? [10, 28, 14] : kind === "major" ? 14 : 8);
    } catch {}
  }
}
