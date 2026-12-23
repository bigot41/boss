"use client";

import type { ReactNode } from "react";
import { create } from "zustand";

/**
 * Boss's own pickers and yes/no questions, in place of the browser's and Android's (`<select>`, `confirm`, `alert`),
 * which ignore the theme. Drawn by components/ui/Asker.tsx; one at a time.
 */

export type Option = { value: string; label: string; icon?: ReactNode };
export type Question = { title: string; body?: string; answer: (value: string | null) => void } & (
  | { kind: "pick"; options: Option[]; current: string }
  | { kind: "sure"; yes: string; no?: string; danger?: boolean }
);

export const useAsk = create<{ q: Question | null }>(() => ({ q: null }));

type Asked<K> = Omit<Extract<Question, { kind: K }>, "answer" | "kind">;

function put(make: (answer: Question["answer"]) => Question) {
  useAsk.getState().q?.answer(null);
  return new Promise<string | null>((resolve) => {
    const q = make((value) => {
      if (useAsk.getState().q === q) useAsk.setState({ q: null });
      resolve(value);
    });
    useAsk.setState({ q });
  });
}

/** One of a few. Null when it was closed without choosing. */
export const pick = <T extends string>(q: Asked<"pick">) => put((answer) => ({ ...q, kind: "pick", answer })) as Promise<T | null>;

/** Yes or no; closing it is a no. */
export const sure = (q: Omit<Asked<"sure">, "no"> & { no?: string }) => put((answer) => ({ no: "Cancel", ...q, kind: "sure", answer })).then((v) => v === "yes");

/** Something to know, with one button. */
export const tell = (title: string, body?: string) => put((answer) => ({ title, body, kind: "sure", yes: "OK", answer }));
