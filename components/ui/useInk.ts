"use client";

import { useSyncExternalStore, type CSSProperties } from "react";
import { INKS, inkFor, inkIndex, watchInks, type Ink } from "@/lib/book-color";

/** The colour a book wears, kept current as its cover is painted or changed. */
export function useInk(id: string): Ink {
  return INKS[useSyncExternalStore(watchInks, () => inkIndex(id), () => 0)] ?? inkFor(id);
}

/** For anything with the class "wears": its ground and its text. Everything inside follows (globals.css). */
export const wear = (ink: Ink) => ({ ["--wear" as string]: ink.bg, ["--wear-fg" as string]: ink.fg }) as CSSProperties;
