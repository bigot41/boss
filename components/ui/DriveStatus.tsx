"use client";

import { useEffect, useState } from "react";
import { sure } from "@/lib/question";
import { api, useAuth } from "@/lib/auth";
import { driveCheck, driveForget, useDrive, type DriveState } from "@/lib/drive";
import { native } from "@/lib/native";

const SAYS: Record<DriveState, string> = {
  checking: "Checking Google Drive…",
  on: "Google Drive is connected. Recorded audio is backed up there.",
  off: "Connect Google Drive to hear your recorded audio on every device.",
  signin: "Sign in first, then you can connect Google Drive.",
  expired: "Google Drive has signed you out. Audio on this device still plays.",
  offline: "No internet. Google Drive picks up again when you're back online.",
  failed: "Google Drive didn't answer.",
  full: "Your Google Drive is full. New audio stays on this device only.",
};

/** One line on how Google Drive stands, and the one thing to do about it. */
export function DriveStatus() {
  const state = useDrive((s) => s.state);
  const who = useAuth((s) => s.status);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  useEffect(() => {
    void driveCheck();
  }, [who]);

  // Google doesn't allow its sign-in inside the Android app.
  const inApp = !!native();
  const again = async () => {
    setBusy(true);
    await driveCheck();
    setBusy(false);
  };
  const disconnect = async () => {
    if (!(await sure({ title: "Disconnect Google Drive?", body: "The audio already there stays in your Drive.", yes: "Disconnect", danger: true }))) return;
    setBusy(true);
    const ok = await api("/api/drive/token", { method: "DELETE" }).then((r) => r.ok, () => false);
    setBusy(false);
    setErr(!ok);
    if (ok) driveForget();
  };
  const act = "shrink-0 font-medium underline underline-offset-2 disabled:opacity-50 [@media(pointer:coarse)]:-my-2 [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:items-center";

  return (
    <div role="status" data-drive={state} className="flex items-center justify-between gap-4 leading-snug">
      <span>
        {err ? "Couldn't disconnect. Try again." : SAYS[state]}
        {(state === "off" || state === "expired") && inApp && ` Open ${window.location.host} in a browser to ${state === "off" ? "connect" : "reconnect"}.`}
      </span>
      {state === "on" && (
        <button type="button" disabled={busy} onClick={() => void disconnect()} className={act}>
          Disconnect
        </button>
      )}
      {(state === "off" || state === "expired") && !inApp && (
        <a href="/api/drive/connect" className={act}>
          {state === "off" ? "Connect" : "Reconnect"}
        </a>
      )}
      {(state === "failed" || state === "full") && (
        <button type="button" disabled={busy} onClick={() => void again()} className={act}>
          {busy ? "Trying…" : "Try again"}
        </button>
      )}
    </div>
  );
}
