"use client";

import Link from "@/components/ui/AppLink";
import { useMemo } from "react";
import { ArrowRight, Check } from "lucide-react";
import { tidyTitle } from "@/lib/article";
import { isOfflineMissing, useOfflineBooks } from "@/lib/offline-books";
import { useStore } from "@/lib/store";

export type Saved = { id: string; title: string };

/** How far along, as a small ring in the pen's colour. */
function Ring({ pct }: { pct: number }) {
  const r = 5.5;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 14 14" className="size-3.5 shrink-0 -rotate-90" aria-hidden>
      <circle cx="7" cy="7" r={r} fill="none" stroke="var(--rule-strong)" strokeWidth="1.8" />
      <circle cx="7" cy="7" r={r} fill="none" stroke="var(--rubric)" strokeWidth="1.8" strokeLinecap="round" strokeDasharray={`${Math.max(0.08, pct) * c} ${c}`} />
    </svg>
  );
}

/**
 * One quiet line under the link bar: what you just saved, what you were in the
 * middle of and the way to the library. Its room is always kept, so the headline above never moves.
 */
export function LibraryLine({ saved }: { saved: Saved | null }) {
  const hydrated = useStore((s) => s.hydrated);
  const library = useStore((s) => s.library);
  const progress = useStore((s) => s.progress);
  const online = useOfflineBooks((s) => s.online);
  const offlineReady = useOfflineBooks((s) => s.ready);
  const savedIds = useOfflineBooks((s) => s.savedIds);

  const reading = useMemo(() => {
    const titles = new Map(library.map((x) => [x.id, x.title]));
    const cur = Object.entries(progress)
      .filter(([id, p]) => titles.has(id) && p.pct > 0 && p.pct < 1)
      .sort((a, b) => b[1].at - a[1].at)[0];
    return cur ? { id: cur[0], title: tidyTitle(titles.get(cur[0])!), pct: cur[1].pct } : null;
  }, [library, progress]);

  if (!hydrated) return <div className="lib-line" aria-hidden />;

  if (saved)
    return (
      <p className="lib-line" key={saved.id}>
        <span className="lib-line-note">
          <Check size={14} className="shrink-0 text-good" />
          <span className="min-w-0 truncate">
            Saved <span className="text-ink">{tidyTitle(saved.title)}</span> to your library
          </span>
        </span>
        <Link href="/library" className="lib-line-go">
          Open <ArrowRight size={13} />
        </Link>
      </p>
    );

  if (!reading && !library.length) return <div className="lib-line" aria-hidden />;

  const readingMissing = reading ? isOfflineMissing(reading.id, online, offlineReady, savedIds) : false;

  return (
    <p className="lib-line">
      {reading ? (
        readingMissing ? (
          <span className="lib-line-note opacity-60">
            <Ring pct={reading.pct} />
            <span className="min-w-0 truncate">
              {reading.title} · Not downloaded
            </span>
          </span>
        ) : (
          <Link href={`/read/${reading.id}`} className="lib-line-note group transition-colors hover:text-ink">
            <Ring pct={reading.pct} />
            <span className="min-w-0 truncate">
              Continue <span className="text-ink">{reading.title}</span>
            </span>
            <span className="shrink-0 tabular-nums text-ink-4">{Math.round(reading.pct * 100)}%</span>
          </Link>
        )
      ) : (
        <span className="lib-line-note">
          {library.length} {library.length === 1 ? "text" : "texts"} on your shelves
        </span>
      )}
      {library.length > 0 && (
        <Link href="/library" className="lib-line-go">
          Your library <ArrowRight size={13} />
        </Link>
      )}
    </p>
  );
}
