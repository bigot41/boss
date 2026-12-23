"use client";

import { useEffect, useState } from "react";
import { finishConnect } from "@/lib/own-key";

// The code works once, and React may run an effect twice in development.
let going: Promise<string> | null = null;

export function Finish() {
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!going) {
      const code = new URLSearchParams(location.search).get("code");
      history.replaceState(null, "", "/connect");
      going = finishConnect(code);
    }
    going.then(
      (back) => location.replace(back),
      (e) => setErr(e instanceof Error && e.name === "Error" ? e.message : "Could not reach OpenRouter. Try again.")
    );
  }, []);
  if (!err) return <p className="text-[15px] text-ink-2">Connecting to OpenRouter…</p>;
  return (
    <div>
      <p role="alert" className="text-[15px] text-ink">{err}</p>
      {/* A full load on purpose: this page is outside the app's shell. */}
      <button type="button" onClick={() => location.replace("/library")} className="add-btn mt-4">
        Back to Boss
      </button>
    </div>
  );
}
