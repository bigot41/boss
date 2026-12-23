"use client";

import { useSyncExternalStore, type CSSProperties } from "react";
import { useStore } from "@/lib/store";
import { INKS, inkFor, inkIndex, watchInks, type Ink } from "@/lib/book-color";

/** The colour a book wears, kept current as its cover is painted or changed. */
export function useInk(id: string): Ink {
  return INKS[useSyncExternalStore(watchInks, () => inkIndex(id), () => 0)] ?? inkFor(id);
}

/** For anything with the class "wears": its ground and its text. Everything inside follows (globals.css). */
export const wear = (ink: Ink) => ({ ["--wear" as string]: ink.bg, ["--wear-fg" as string]: ink.fg }) as CSSProperties;

/** A book's own colour, or the theme's when the reader picked that (Aa > Look > Player). `ink` is null on the theme. */
export function useWear(id: string): { ink: Ink | null; className: string; style?: CSSProperties } {
  const ink = useInk(id);
  const byTheme = useStore((s) => s.settings.playerColor === "theme");
  return byTheme ? { ink: null, className: "wears-theme" } : { ink, className: "wears", style: wear(ink) };
}
