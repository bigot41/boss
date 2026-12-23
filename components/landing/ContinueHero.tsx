"use client";

import Link from "@/components/ui/AppLink";
import { useEffect, useMemo } from "react";
import { Check, Headphones, Plus, WifiOff, X } from "lucide-react";
import { Cover, Plate } from "@/components/library/Book";
import { readingMinutes, tidyTitle } from "@/lib/article";
import { bylineOf } from "@/lib/book-name";
import { topicOf, type Book } from "@/lib/library";
import { isOfflineMissing, useOfflineBooks } from "@/lib/offline-books";
import { useStore } from "@/lib/store";
import { useWear } from "@/components/ui/useInk";
import type { Saved } from "./LibraryLine";

type Props = {
  saved: Saved | null;
  addOpen: boolean;
  onToggleAdd: () => void;
  addSlot: React.ReactNode;
  /** The top bar, drawn on the book's colour. */
  bar: React.ReactNode;
};

function toBook(x: ReturnType<typeof useStore.getState>["library"][number], pct: number, marks: number): Book {
  return {
    id: x.id,
    title: tidyTitle(x.title),
    author: bylineOf(x),
    year: x.year,
    url: x.sourceUrl,
    topic: topicOf(x.topic),
    minutes: readingMinutes(x.words),
    dek: x.dek,
    tags: x.tags ?? [],
    favorite: Boolean(x.favorite),
    pct,
    highlights: marks,
    added: x.addedAt,
    finished: x.finishedAt,
    image: x.image,
    cover: x.cover,
    agent: x.addedBy === "agent",
  };
}

const span = (min: number) => (min >= 90 ? `${Math.round(min / 60)} hours` : `${Math.max(1, Math.round(min))} min`);

/**
 * Home for someone with books: the one in progress takes the whole top of the screen, in its own colour,
 * with Continue and Listen under the thumb. The next six stand below it.
 */
export function ContinueHero({ saved, addOpen, onToggleAdd, addSlot, bar }: Props) {
  const library = useStore((s) => s.library);
  const progress = useStore((s) => s.progress);
  const highlights = useStore((s) => s.highlights);
  const listenOn = useStore((s) => s.settings.listen);
  const theme = useStore((s) => s.settings.theme);
  const online = useOfflineBooks((s) => s.online);
  const offlineReady = useOfflineBooks((s) => s.ready);
  const savedIds = useOfflineBooks((s) => s.savedIds);

  const ordered = useMemo(() => {
    const books = library.map((x) => ({
      item: x,
      book: toBook(x, progress[x.id]?.pct ?? 0, (highlights[x.id] ?? []).length),
      touched: progress[x.id]?.at || x.addedAt,
    }));
    const inProg = (p: number) => (p > 0 && p < 1 ? 1 : 0);
    return books.sort((a, b) => inProg(b.book.pct) - inProg(a.book.pct) || b.touched - a.touched);
  }, [library, progress, highlights]);

  const hero = ordered[0];
  const worn = useWear(hero?.book.id ?? "");
  const bookColour = worn.ink?.bg;

  // The phone's status bar takes the book's colour while Home is up, unless the theme colours this.
  useEffect(() => {
    if (!bookColour) return;
    const metas = [...document.querySelectorAll('meta[name="theme-color"]')];
    const before = metas.map((m) => m.getAttribute("content") ?? "");
    metas.forEach((m) => m.setAttribute("content", bookColour));
    return () => metas.forEach((m, i) => m.setAttribute("content", before[i]));
  }, [bookColour, theme]);

  if (!hero) return null;

  const { book } = hero;
  const rest = ordered.slice(1, 7);
  const reading = book.pct > 0 && book.pct < 1;
  const missing = isOfflineMissing(book.id, online, offlineReady, savedIds);
  const showListen = listenOn || Boolean(hero.item.listen);
  const title = tidyTitle(book.title);
  const size = title.length <= 14 ? "clamp(46px,14vw,104px)" : title.length <= 34 ? "clamp(36px,10vw,82px)" : "clamp(28px,7.4vw,60px)";

  return (
    <>
      <section className={`${worn.className} home-now`} style={worn.style} aria-label="The book you're reading">
        {bar}
        <div className="home-now-in">
          <h1 className="shout home-now-title" style={{ fontSize: size }}>
            {title}
          </h1>
          <div className="home-now-side">
            {book.author && <p className="text-[15px] font-medium leading-snug">{book.author}</p>}
            <p className="mt-0.5 text-[15px] tabular-nums leading-snug text-ink-3">
              {book.pct >= 1 ? "Finished" : reading ? `${Math.round(book.pct * 100)}% read, ${span(book.minutes * (1 - book.pct))} left` : book.minutes > 0 ? `${span(book.minutes)} to read` : "Not started"}
            </p>
            {reading && (
              <div className="mt-3 h-[5px] overflow-hidden rounded-full bg-rule" aria-hidden>
                <span className="home-now-bar block h-full rounded-full bg-ink" style={{ width: `${Math.max(3, book.pct * 100)}%` }} />
              </div>
            )}
            {missing ? (
              <p className="mt-5 flex min-h-12 items-center gap-2 text-[15px] font-semibold">
                <WifiOff size={17} aria-hidden /> Not on this device. It opens when you&rsquo;re back online.
              </p>
            ) : (
              <div className="home-now-do">
                <Link href={`/read/${book.id}`} data-hero-continue className="home-btn is-solid">
                  {book.pct >= 1 ? "Read again" : reading ? "Continue" : "Start reading"}
                </Link>
                {showListen && (
                  <Link href={`/read/${book.id}?listen`} className="home-btn">
                    <Headphones size={18} strokeWidth={2.2} aria-hidden /> Listen
                  </Link>
                )}
              </div>
            )}
          </div>
          <div className="home-now-cover" aria-hidden>
            <Plate book={book} />
          </div>
        </div>
      </section>

      <div className="home-rest">
        {saved && (
          <p className="mb-5 flex items-center justify-between gap-3 text-[14.5px] text-ink-2">
            <span className="flex min-w-0 items-center gap-2">
              <Check size={16} className="shrink-0 text-good" aria-hidden />
              <span className="truncate">
                Saved <b className="font-semibold text-ink">{tidyTitle(saved.title)}</b>
              </span>
            </span>
          </p>
        )}
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-[21px] font-bold tracking-[-0.02em] text-ink">Your shelf</h2>
          <div className="flex items-center gap-1">
            <button type="button" onClick={onToggleAdd} aria-expanded={addOpen} className="home-quiet">
              {addOpen ? <X size={16} aria-hidden /> : <Plus size={17} aria-hidden />}
              {addOpen ? "Close" : "Add"}
            </button>
            <Link href="/library" className="home-quiet">
              See all
            </Link>
          </div>
        </div>
        {addOpen && <div className="mb-5">{addSlot}</div>}
        {rest.length > 0 ? (
          <ul className="home-grid">
            {rest.map(({ book: b }) => {
              const gone = isOfflineMissing(b.id, online, offlineReady, savedIds);
              const state = gone ? "Not saved" : b.pct >= 1 ? "Finished" : b.pct > 0 ? `${Math.round(b.pct * 100)}%` : "New";
              const inside = (
                <>
                  <span className="home-cover">
                    <Cover book={b} />
                  </span>
                  <span className="mt-1.5 flex items-center gap-2 text-[12.5px] font-medium tabular-nums text-ink-3">
                    {state}
                    {b.pct > 0 && b.pct < 1 && !gone && (
                      <span className="h-[3px] flex-1 overflow-hidden rounded-full bg-sunk" aria-hidden>
                        <span className="block h-full rounded-full bg-ink" style={{ width: `${b.pct * 100}%` }} />
                      </span>
                    )}
                  </span>
                </>
              );
              return (
                <li key={b.id}>
                  {gone ? (
                    <div className="opacity-55">{inside}</div>
                  ) : (
                    <Link href={`/read/${b.id}`} aria-label={[b.title, b.author, state].filter(Boolean).join(", ")} className="home-book">
                      {inside}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-[15px] text-ink-3">This is your only book so far. Add a link, a PDF or an EPUB and it stands here.</p>
        )}
      </div>
    </>
  );
}
