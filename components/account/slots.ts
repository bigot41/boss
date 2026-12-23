"use client";

import { create } from "zustand";

/** The places in the top bars where the account picture goes, filled in once Clerk has loaded. */
export const useAccountSlots = create<{ slots: Set<HTMLElement> }>(() => ({ slots: new Set() }));

export function slotRef(el: HTMLElement | null) {
  if (!el) return;
  useAccountSlots.setState((s) => ({ slots: new Set(s.slots).add(el) }));
  return () =>
    useAccountSlots.setState((s) => {
      const slots = new Set(s.slots);
      slots.delete(el);
      return { slots };
    });
}
