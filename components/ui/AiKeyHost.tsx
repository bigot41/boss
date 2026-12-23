"use client";

import dynamic from "next/dynamic";
import { useOwnKey } from "@/lib/own-key";

const AiKeyModal = dynamic(() => import("./AiKey").then((m) => m.AiKeyModal), { ssr: false });

/** One place for the "Your AI key" window, so anything can open it with askForKey(). */
export function AiKeyHost() {
  return useOwnKey((s) => s.asking) ? <AiKeyModal /> : null;
}
