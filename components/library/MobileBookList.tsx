"use client";

import Link from "@/components/ui/AppLink";
import { Headphones, Smartphone, WifiOff } from "lucide-react";
import { fmtMinutes, type Book } from "@/lib/library";
import { useStore } from "@/lib/store";
import { useGrow } from "@/components/ui/useGrow";
import { Cover } from "./Book";

/**
 * The library on a phone: one row a book, with Continue and Listen one tap away.
 * The cover and title open the book itself: rename, topic, new cover, remove.
 */
export function MobileBookList({
  books,
  shown,
  savedIds,
  offlineReady,
  offlineMissing,
  onOpen,
}: {
  books: Book[];
  shown: Set<string>;
  savedIds: Set<string>;
  offlineReady: boolean;
  offlineMissing: Set<string>;
  onOpen: (b: Book, el: HTMLElement) => void;
}) {
  const listenOn = useStore((s) => s.settings.listen);
  const progress = useStore((s) => s.progress);
  const visible = books.filter((b) => shown.has(b.id));

  // Only what is near the screen is drawn: a shelf of hundreds opens as fast as a shelf of ten.
  const { count, end, more } = useGrow(visible.length, 8);

  if (!visible.length) return null;

  return (
    <ul className="mt-2" aria-label="Books">
      {visible.slice(0, count).map((b) => {
        const missing = offlineMissing.has(b.id);
        const onPhone = offlineReady && savedIds.has(b.id) && !missing;
        const reading = b.pct > 0 && b.pct < 1;
        const saved = progress[b.id];
        const listenHref = `/read/${b.id}?listen=${saved && reading ? `${encodeURIComponent(saved.block)}${saved.off ? `&off=${saved.off}` : ""}` : "start"}`;

        return (
          <li key={b.id} className={`lib-row flex gap-4 py-3 ${missing ? "opacity-60" : ""}`}>
            <button
              type="button"
              data-book={b.id}
              data-offline-missing={missing || undefined}
              onClick={(e) => onOpen(b, e.currentTarget)}
              aria-label={`About ${b.title}`}
              className="mbl-cover aspect-[2/3] w-[88px] shrink-0 self-start overflow-hidden rounded-[3px] transition-transform active:scale-[0.97]"
            >
              <Cover book={b} />
            </button>
            <div className="flex min-w-0 flex-1 flex-col">
              <button type="button" tabIndex={-1} aria-hidden onClick={(e) => onOpen(b, e.currentTarget.closest("li")!.querySelector<HTMLElement>(".mbl-cover")!)} className="text-left">
                <span className="line-clamp-2 text-[17px] font-bold leading-[1.15] tracking-[-0.018em] text-ink">{b.title}</span>
                {b.author && <span className="mt-1 block truncate text-[14px] text-ink-3">{b.author}</span>}
              </button>
              <p className="mt-1 flex items-center gap-1.5 text-[13px] tabular-nums text-ink-3">
                {missing ? (
                  <>
                    <WifiOff size={13} aria-hidden /> Not on this device
                  </>
                ) : (
                  <>
                    {b.pct >= 1 ? "Finished" : reading ? `${Math.round(b.pct * 100)}% of ${fmtMinutes(b.minutes)}` : fmtMinutes(b.minutes)}
                    {onPhone && <Smartphone size={13} className="text-good" aria-label="On this device" />}
                  </>
                )}
              </p>
              {!missing && (
                <div className="mt-auto flex gap-2 pt-2">
                  <Link href={`/read/${b.id}`} className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full bg-[var(--rubric)] px-4 text-[14.5px] font-bold text-rubric-fg transition-transform active:scale-[0.97]">
                    {b.pct >= 1 ? "Read again" : reading ? "Continue" : "Start"}
                  </Link>
                  {listenOn && (
                    <Link href={listenHref} aria-label={`Listen to ${b.title}`} className="grid size-11 shrink-0 place-items-center rounded-full bg-sunk text-ink transition-transform active:scale-[0.97]">
                      <Headphones size={18} strokeWidth={2.1} aria-hidden />
                    </Link>
                  )}
                </div>
              )}
            </div>
          </li>
        );
      })}
      {more && <li ref={end} aria-hidden className="h-px" />}
    </ul>
  );
}
