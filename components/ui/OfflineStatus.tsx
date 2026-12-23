"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { ChevronRight, Loader2, WifiOff } from "lucide-react";
import { useOfflineBooks } from "@/lib/offline-books";
import { useStore } from "@/lib/store";

const OnPhone = dynamic(() => import("./OnPhone").then((m) => m.OnPhone), { ssr: false });

/** Small line shown when the device has no connection. */
export function OfflineBanner({ className = "" }: { className?: string }) {
  const online = useOfflineBooks((s) => s.online);
  if (online) return null;
  return (
    <p role="status" className={`inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-3 ${className}`}>
      <WifiOff size={13} className="shrink-0" aria-hidden />
      No internet. Books on this device still open.
    </p>
  );
}

/** One line for the shelves, "12 of 14 books on this phone", that opens the whole story. */
export function OfflineStatus({ className = "" }: { className?: string }) {
  const hydrated = useStore((s) => s.hydrated);
  const library = useStore((s) => s.library);
  const { online, ready, now, savedIds, failedIds } = useOfflineBooks();
  const [open, setOpen] = useState(false);
  // Back from Google's "allow" page: show how it went.
  const [cameBack, setCameBack] = useState<string>();
  useEffect(() => {
    const url = new URL(window.location.href);
    const how = url.searchParams.get("drive");
    if (!how) return;
    url.searchParams.delete("drive");
    window.history.replaceState(window.history.state, "", url);
    setCameBack(how);
    setOpen(true);
  }, []);
  // Leaving the screen closes it, so it isn't waiting there on the way back.
  useEffect(() => () => setOpen(false), []);

  const own = library.filter((x) => x.origin !== "sample");
  const show = hydrated && ready && own.length > 0;
  if (!show && !open) return null;
  const saved = own.filter((x) => savedIds.has(x.id)).length;
  const failed = own.filter((x) => failedIds.has(x.id) && !savedIds.has(x.id)).length;
  const says =
    saved >= own.length ? "Every book is on this device" : failed && !now ? `${failed === 1 ? "1 book" : `${failed} books`} didn't download` : `${saved} of ${own.length} books on this device`;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className={`inline-flex min-h-8 items-center gap-1.5 text-[13.5px] font-medium tabular-nums text-ink-2 hover:text-ink [@media(pointer:coarse)]:min-h-11 ${className}`}
      >
        {!online ? <WifiOff size={14} aria-hidden /> : now ? <Loader2 size={14} className="animate-spin" aria-hidden /> : null}
        {!online && "No internet. "}
        {says}
        <ChevronRight size={14} className="text-ink-3" aria-hidden />
      </button>
      {open && (
        <OnPhone
          cameBack={cameBack}
          onClose={() => {
            setOpen(false);
            setCameBack(undefined);
          }}
        />
      )}
    </>
  );
}

/** The phone wouldn't take a note. It is still in the app and being tried again, so say what to do. */
export function NotSaved() {
  const failed = useStore((s) => s.saveFailed);
  const opened = useStore((s) => s.notesReady);
  const [open, setOpen] = useState(false);
  if (!failed && !open) return null;
  return (
    <>
      {failed && (
        <div role="alert" className="fixed inset-x-3 top-[calc(env(safe-area-inset-top)+10px)] z-[79] mx-auto flex max-w-[460px] items-center gap-3 rounded-[16px] bg-lens py-2 pl-4 pr-2 text-[14px] leading-snug text-lens-fg shadow-pop">
          <span className="flex-1 py-2">
            {opened ? "Your last note isn't saved yet: this device may be full. Keep the app open." : "Your notes haven't opened yet. They are safe, and the app is trying again."}
          </span>
          {opened && <button type="button" onClick={() => setOpen(true)} className="min-h-11 shrink-0 rounded-[10px] px-3 font-medium underline underline-offset-2">
            Free up space
          </button>}
        </div>
      )}
      {open && <OnPhone onClose={() => setOpen(false)} />}
    </>
  );
}
