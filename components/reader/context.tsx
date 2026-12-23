"use client";

import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import { create } from "zustand";
import type { DocIndex } from "@/lib/doc";

export type ReaderApi = {
  ix: DocIndex;
  /** Scroll a paragraph into view and flash it. */
  jumpTo: (n: number, opts?: { flash?: boolean }) => void;
  jumpToBlock: (blockId: string, opts?: { flash?: boolean }) => void;
  /** Ensure a block is mounted in the DOM window (no-op when not virtualized). */
  ensureBlock: (blockId: string) => void;
  /** Back to the top of the text (works deep in a long, windowed book). */
  toTop: () => void;
  /** Show a floating preview of a paragraph next to a citation chip. */
  peek: (n: number | null, rect?: DOMRect) => void;
};

export const ReaderContext = createContext<ReaderApi | null>(null);

export function useReader(): ReaderApi {
  const v = useContext(ReaderContext);
  if (!v) throw new Error("useReader outside ReaderContext");
  return v;
}

/** Shared reading position so scroll updates only TopBar & open Contents without re-rendering all Block nodes. */
export const useReaderPos = create<{
  current: string | null;
  pastTitle: boolean;
  set: (p: Partial<{ current: string | null; pastTitle: boolean }>) => void;
}>((set) => ({
  current: null,
  pastTitle: false,
  set: (p) => set(p),
}));

export function useMedia(query: string, _fallback = false): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    [query]
  );
  const getSnapshot = useCallback(() => window.matchMedia(query).matches, [query]);
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

