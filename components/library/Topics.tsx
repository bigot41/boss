"use client";

import { ViewTransition } from "react";
import { fmtMinutes, lookOf, topicArtSrc, type Book, type Topic } from "@/lib/library";
import { Cover, Glyph } from "./Book";

const hours = (books: Book[]) => fmtMinutes(books.reduce((n, b) => n + b.minutes, 0));

/** Every topic as a card: its drawing, its name, and its books standing in a row. */
export function TopicGrid({ topics, onPick }: { topics: { topic: Topic; books: Book[] }[]; onPick: (t: Topic) => void }) {
  return (
    <div className="topic-grid">
      {topics.map(({ topic: t, books }, i) => (
        <button
          key={t.key}
          type="button"
          className="topic-card"
          onClick={() => onPick(t)}
          style={{ ["--c" as string]: t.shades[0], ["--c-deep" as string]: t.shades[2], ["--i" as string]: i }}
        >
          <ViewTransition name={`topic-art-${t.key}`} share="lib-morph" default="none">
            <div className="topic-card-art">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={topicArtSrc(t.key)} alt="" width={512} height={512} loading="lazy" decoding="async" draggable={false} />
            </div>
          </ViewTransition>
          <div className="relative flex items-end justify-between gap-4 px-5 pb-1 pt-4">
            <div className="min-w-0">
              <ViewTransition name={`topic-name-${t.key}`} share="lib-morph" default="none">
                <h3 className="w-fit font-bold text-[24px] leading-[1.05] tracking-[-0.015em] text-ink">
                  <Glyph k={t.key} size={30} className="mr-2 -mt-1" />
                  {t.name}
                </h3>
              </ViewTransition>
              <p className="mt-1.5 text-[13px] text-ink-3">
                {books.length} {books.length === 1 ? "piece" : "pieces"} · {hours(books)}
              </p>
            </div>
          </div>
          <div className="mini-shelf" aria-hidden>
            {books.slice(0, 14).map((b, j) => {
              const l = lookOf(b);
              return (
                <ViewTransition key={b.id} name={`book-${b.id}`} share="lib-morph" default="none">
                  <span className="mini-spine" style={{ width: Math.round(l.w * 0.36), height: Math.round(l.h * 0.27), background: l.color, ["--j" as string]: j }} />
                </ViewTransition>
              );
            })}
          </div>
        </button>
      ))}
    </div>
  );
}

/** One topic, its books face-out, like the table at the front of a bookshop. */
export function TopicPage({ topic: t, books, tools, offlineMissing, savedIds, offlineReady, onOpen }: { topic: Topic; books: Book[]; tools?: React.ReactNode; offlineMissing?: Set<string>; savedIds?: Set<string>; offlineReady?: boolean; onOpen: (b: Book, el: HTMLElement) => void }) {
  return (
    <div style={{ ["--c" as string]: t.shades[0] }}>
      <header className="topic-head">
        <ViewTransition name={`topic-art-${t.key}`} share="lib-morph" default="none">
          <div className="topic-head-art">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={topicArtSrc(t.key)} alt="" width={512} height={512} decoding="async" draggable={false} />
          </div>
        </ViewTransition>
        <div className="relative max-w-[640px]">
          <ViewTransition name={`topic-name-${t.key}`} share="lib-morph" default="none">
            <h2 className="w-fit shout text-[clamp(40px,6vw,72px)] text-ink">
              <Glyph k={t.key} size={64} className="mr-3 !align-[-0.12em] max-sm:!size-[44px]" />
              {t.name}
            </h2>
          </ViewTransition>
          <p className="mt-4 text-pretty text-[17px] leading-[1.5] text-ink-2">{t.blurb}</p>
          <p className="mt-3 text-[13px] text-ink-3">
            {books.length} {books.length === 1 ? "piece" : "pieces"} · {hours(books)} of reading
            {books.some((b) => b.pct > 0 && b.pct < 1) && ` · ${books.filter((b) => b.pct > 0 && b.pct < 1).length} in progress`}
          </p>
        </div>
      </header>

      {tools}

      <ul className="face-out">
        {books.map((b, i) => {
          const missing = Boolean(offlineMissing?.has(b.id));
          const onPhone = Boolean(offlineReady && savedIds?.has(b.id) && !missing);
          return (
            <li key={b.id} style={{ ["--i" as string]: i }}>
              <button
                type="button"
                className="face-btn"
                data-offline-missing={missing || undefined}
                aria-label={[b.title, b.author, missing && "not on this device"].filter(Boolean).join(", ")}
                onClick={(e) => onOpen(b, e.currentTarget.querySelector(".face-cover") as HTMLElement)}
              >
                <ViewTransition name={`book-${b.id}`} share="lib-morph" default="none">
                  <div className="face-cover">
                    <Cover book={b} />
                    {b.pct > 0 && b.pct < 1 && <span className="face-ribbon" aria-hidden />}
                    {onPhone && <span aria-label="On this device" className="absolute right-2 top-2 size-2.5 rounded-full bg-good ring-2 ring-raised" />}
                  </div>
                </ViewTransition>
              </button>
              <p className="mt-3 flex items-center gap-2 text-[12.5px] text-ink-3">
                <span>{fmtMinutes(b.minutes)}</span>
                {missing ? (
                  <>
                    <span aria-hidden>·</span>
                    <span>Not downloaded</span>
                  </>
                ) : (
                  b.pct > 0 && (
                    <>
                      <span aria-hidden>·</span>
                      <span className={b.pct >= 1 ? "text-good" : "text-rubric-text"}>{b.pct >= 1 ? "Read" : `${Math.round(b.pct * 100)}%`}</span>
                    </>
                  )
                )}
                {b.favorite && <span aria-label="Favourite">⭐</span>}
              </p>
            </li>
          );
        })}
        {!books.length && <li className="col-span-full py-16 text-center text-[14px] text-ink-3">Nothing here matches.</li>}
      </ul>
    </div>
  );
}
