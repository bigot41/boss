"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Loader2, X } from "lucide-react";
import { pick, sure } from "@/lib/question";
import { tidyTitle } from "@/lib/article";
import { coverKey } from "@/lib/covers";
import { isPainted } from "@/lib/library";
import { useAuth } from "@/lib/auth";
import { deleteBookAudio, tally } from "@/lib/audio-cache";
import { connection, useOfflineBooks } from "@/lib/offline-books";
import { audioBytes, bigFilesOk, LIMITS, MB, sizeText } from "@/lib/phone-plan";
import { useStore } from "@/lib/store";
import { useSync, type SyncPhase } from "@/lib/sync";
import { DriveStatus } from "./DriveStatus";

const SYNC: Record<SyncPhase, string> = {
  off: "Sign in to see your books and notes on every device.",
  working: "Syncing your books and notes…",
  done: "Books and notes are synced.",
  waiting: "No internet. Your changes are saved here and will sync later.",
  failed: "Sync didn't go through. It will try again by itself.",
};

/** How the trip to Google went, when it went wrong. */
const DRIVE_TRIP: Record<string, string> = {
  signin: "Google Drive wasn't connected: sign in here first.",
  expired: "Google Drive wasn't connected: the request took too long. Try again.",
  denied: "Google Drive wasn't connected: access wasn't allowed.",
  failed: "Google Drive wasn't connected. Try again.",
};

function Line({ name, done, total, busy, waiting }: { name: string; done: number; total: number; busy: boolean; waiting?: string }) {
  return (
    <li className="py-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[15px] font-medium text-ink">{name}</span>
        <span className="flex items-center gap-1.5 text-[13.5px] tabular-nums text-ink-2">
          {busy && <Loader2 size={13} className="animate-spin" aria-hidden />}
          {total && done >= total ? "All saved" : `${done} of ${total}`}
        </span>
      </div>
      <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-sunk" aria-hidden>
        <span className="block h-full origin-left rounded-full bg-[var(--rubric)] transition-transform duration-300" style={{ transform: `scaleX(${total ? done / total : 0})` }} />
      </span>
      {waiting && done < total && <span className="mt-1.5 block text-[13px] text-ink-3">{waiting}</span>}
    </li>
  );
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className="flex min-h-12 w-full items-center justify-between gap-4 text-left text-[15px] text-ink">
      {label}
      <span className={`relative block h-[26px] w-[46px] shrink-0 rounded-full transition-colors ${on ? "bg-[var(--rubric)]" : "bg-rule-strong"}`}>
        <span className={`absolute left-[3px] top-[3px] size-5 rounded-full bg-raised shadow transition-transform duration-150 ${on ? "translate-x-5" : ""}`} />
      </span>
    </button>
  );
}

/** Everything about what is on this phone: what works with no signal, how much room it takes, and whether sync and Drive are well. */
export function OnPhone({ onClose, cameBack }: { onClose: () => void; cameBack?: string }) {
  const library = useStore((s) => s.library);
  const { online, now, savedIds, failedIds, coverIds, audio, audioRev, prefs, setPrefs, keepUp, refresh } = useOfflineBooks();
  const sync = useSync();
  const signedIn = useAuth((s) => s.status === "in");
  const [sizes, setSizes] = useState(() => tally());
  const [used, setUsed] = useState<number | null>(null);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    setSizes(tally());
    void navigator.storage?.estimate?.().then((e) => setUsed(e.usage ?? null), () => {});
  }, [audioRev, now]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", key);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", key);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const own = library.filter((x) => x.origin !== "sample");
  const painted = own.flatMap((x) => (isPainted(x.cover) ? [coverKey(x.id, x.cover)] : []));
  const failed = own.filter((x) => failedIds.has(x.id) && !savedIds.has(x.id)).length;
  const net = connection();
  const hold = !online ? "Waiting for internet." : bigFilesOk({ online, type: net?.type, saveData: net?.saveData }, prefs.wifiOnly) ? undefined : "Waiting for Wi-Fi.";
  const titleOf = (id: string) => tidyTitle(own.find((x) => x.id === id)?.title ?? "A removed book");
  const books = Object.entries(sizes)
    .filter(([, x]) => x.bytes > 0)
    .sort((a, b) => b[1].bytes - a[1].bytes);
  const total = audioBytes(sizes);

  return createPortal(
    <div className="fixed inset-0 z-[80]" role="presentation">
      <div className="absolute inset-0 bg-scrim" style={{ animation: "fade 0.15s both" }} onClick={onClose} />
      <section role="dialog" aria-modal aria-label="On this device" className="add-panel">
        <header className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[22px] font-semibold leading-tight tracking-tight text-ink">On this device</h2>
            <p className="mt-1 text-[14px] text-ink-3">These work with no internet.{used ? ` ${sizeText(used)} used.` : ""}</p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="-mr-1.5 grid size-11 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-sunk hover:text-ink">
            <X size={19} />
          </button>
        </header>

        <ul className="mt-3 divide-y divide-rule">
          <Line name="Books" done={own.filter((x) => savedIds.has(x.id)).length} total={own.length} busy={now === "texts"} waiting={online ? undefined : "Waiting for internet."} />
          {painted.length > 0 && <Line name="Covers" done={painted.filter((k) => coverIds.has(k)).length} total={painted.length} busy={now === "covers"} waiting={hold} />}
          {audio && <Line name={`Audio for ${titleOf(audio.book)}`} done={audio.done} total={audio.total} busy />}
        </ul>
        {failed > 0 && online && now !== "texts" && (
          <p className="flex items-center justify-between gap-4 rounded-[12px] bg-sunk px-3.5 py-2.5 text-[14px] text-ink-2">
            {failed === 1 ? "1 book didn't download." : `${failed} books didn't download.`}
            <button type="button" onClick={() => void keepUp({ retryFailed: true })} className="min-h-11 shrink-0 font-medium text-ink underline underline-offset-2">
              Try again
            </button>
          </p>
        )}

        <div className="mt-2 border-t border-rule pt-1">
          <Switch label="Download audio for the book I'm on" on={prefs.audio} onChange={(audio) => setPrefs({ audio })} />
          <Switch label="Covers and audio on Wi-Fi only" on={prefs.wifiOnly} onChange={(wifiOnly) => setPrefs({ wifiOnly })} />
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={() =>
              void pick({ title: "Stop downloading audio at", options: LIMITS.map((m) => ({ value: String(m), label: sizeText(m * MB) })), current: String(prefs.limitMb) }).then(
                (v) => v && setPrefs({ limitMb: Number(v) })
              )
            }
            className="flex min-h-12 w-full items-center justify-between gap-4 text-left text-[15px] text-ink"
          >
            Stop downloading audio at
            <span className="flex h-11 items-center gap-1.5 rounded-[12px] border border-rule bg-bg px-3 tabular-nums">
              {sizeText(prefs.limitMb * MB)} <ChevronDown size={14} strokeWidth={2.2} className="text-ink-3" aria-hidden />
            </span>
          </button>
        </div>

        {books.length > 0 && (
          <div className="mt-2 border-t border-rule pt-4">
            <h3 className="flex justify-between text-[15px] font-semibold text-ink">
              Saved audio <span className="font-normal tabular-nums text-ink-3">{sizeText(total)}</span>
            </h3>
            <ul className="mt-1">
              {books.map(([id, x]) => (
                <li key={id} className="flex min-h-11 items-center justify-between gap-3 text-[14px]">
                  <span className="min-w-0 flex-1 truncate text-ink-2">{titleOf(id)}</span>
                  <span className="tabular-nums text-ink-3">{sizeText(x.bytes)}</span>
                  <button
                    type="button"
                    aria-label={`Remove the audio of ${titleOf(id)} from this device`}
                    onClick={async () => {
                      const yes = await sure({ title: "Remove this audio?", body: `The audio of “${titleOf(id)}” comes off this device. A copy in Google Drive stays there.`, yes: "Remove", danger: true });
                      if (yes) void deleteBookAudio(id).then(() => setSizes(tally()));
                    }}
                    className="min-h-11 shrink-0 pl-1 font-medium text-ink underline underline-offset-2"
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-3 space-y-3 border-t border-rule pt-4 text-[14px] text-ink-2">
          <p role="status">{SYNC[signedIn && sync.phase === "off" ? "working" : sync.phase]}</p>
          {cameBack && DRIVE_TRIP[cameBack] && <p role="alert" className="font-medium text-ink">{DRIVE_TRIP[cameBack]}</p>}
          <DriveStatus />
        </div>
      </section>
    </div>,
    document.body
  );
}
