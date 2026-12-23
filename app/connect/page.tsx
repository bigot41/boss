import type { Metadata } from "next";
import { Finish } from "./Finish";

export const metadata: Metadata = { title: "Connecting, Boss", referrer: "no-referrer" };

/** OpenRouter sends the reader back here with a one-time code. */
export default function Connect() {
  return (
    <main className="grid min-h-dvh place-items-center px-6 text-center">
      <Finish />
    </main>
  );
}
