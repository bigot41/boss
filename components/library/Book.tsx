"use client";

import { memo, useEffect, useState } from "react";
import { paintedUrl } from "@/lib/covers";
import { useInk } from "@/components/ui/useInk";
import { measureInk } from "@/lib/book-color";
import { iconSrc, isPainted, lookOf, TOPIC, type Book, type TagKey, type TopicKey } from "@/lib/library";

/** One of the library's own emoji: a small clay figure for a topic or a tag. */
export function Glyph({ k, size = 18, className = "" }: { k: TopicKey | TagKey; size?: number; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={iconSrc(k)} alt="" width={size} height={size} draggable={false} decoding="async" className={`glyph ${className}`} />;
}

const SUFFIX_RE = /\s*,?\s*\b(?:et\s+al\.?|jr\.?|sr\.?|ii|iii|iv|v|ph\.?d\.?|m\.?d\.?)\s*$/i;
function lastName(a: string) {
  let clean = a.split(/&|,| and /)[0].trim();
  while (SUFFIX_RE.test(clean)) clean = clean.replace(SUFFIX_RE, "").trim();
  return clean.split(/\s+/).slice(-1)[0] || a;
}

/** A paperback seen end-on: a heavy title running down it, the author at the foot. */
export const Spine = memo(function Spine({ book }: { book: Book }) {
  useInk(book.id);
  const { w, h, color, fg, style } = lookOf(book);
  const wide = w >= 52;
  const by = lastName(book.author);
  // The author across the foot, as large as fits; on a spine too slim for the
  // whole name, it runs down after the title instead of being cut off.
  const bySize = Math.min(11, w * 0.22, (w - 12) / Math.max(1, by.length * 0.56));
  const narrow = w < 44 || bySize < 8;
  // Fit the title down the spine: shrink a long one, within reason, before it is cut short.
  const per = 0.6;
  const room = h - (style === "label" ? 92 : style === "bands" ? 96 : 70);
  const chars = book.title.length + (narrow ? by.length * 0.8 + 2 : 0);
  const base = Math.max(10.5, Math.min(15.5, w * 0.36)) * 0.9;
  const size = Math.max(wide ? 7.8 : 8.5, Math.min(base, (room * (wide ? 2.6 : 0.95)) / (chars * per)));
  const reading = book.pct > 0 && book.pct < 1;
  return (
    <div
      className={`spine ${narrow ? "is-narrow" : ""} ${wide ? "is-wide" : ""}`}
      data-style={style}
      style={{ width: w, height: h, background: color, color: fg, ["--fg" as string]: fg, ["--c" as string]: color }}
    >
      {reading && <span className="spine-ribbon" aria-hidden />}
      {style === "bands" && (
        <>
          <span className="spine-bands top" />
          <span className="spine-bands bottom" />
        </>
      )}
      <span className={`spine-title-wrap ${style === "label" ? "is-label" : ""}`}>
        <span className="spine-title" style={{ fontSize: size }}>
          {book.title}
          {narrow && by && <span className="spine-by">{by}</span>}
        </span>
      </span>
      {!narrow && (
        <span className="spine-author" style={{ fontSize: bySize }}>
          {by}
        </span>
      )}
    </div>
  );
});

/**
 * The picture on a cover, best first: a painted cover (bundled, or painted for
 * this text), then the page's own picture printed in the topic's ink, then the
 * book's own colour with its topic's figure on it.
 */
export function Plate({ book, reveal = false }: { book: Book; reveal?: boolean }) {
  const ink = useInk(book.id);
  const [painted, setPainted] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    if (!isPainted(book.cover)) return;
    let live = true;
    void paintedUrl(book.id, book.cover).then((u) => live && setPainted(u));
    return () => {
      live = false;
    };
  }, [book.id, book.cover]);

  const cls = reveal ? "is-revealing" : "";
  if (book.cover?.startsWith("/") || painted) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={painted ?? book.cover} alt="" loading="lazy" decoding="async" draggable={false} className={cls} onLoad={(e) => measureInk(book.id, e.currentTarget)} />;
  }
  if (book.image && !broken) {
    const t = TOPIC[book.topic];
    return (
      <span className="duotone" style={{ ["--ink-c" as string]: t.shades[2] }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={book.image} alt="" decoding="async" loading="lazy" draggable={false} referrerPolicy="no-referrer" className={cls} onError={() => setBroken(true)} />
      </span>
    );
  }
  return (
    <span className="plate-plain" style={{ background: ink.bg }}>
      <Glyph k={book.topic} size={96} />
    </span>
  );
}

/**
 * The front of a book: its title set as large as it goes on its own colour, the picture under it.
 * Sized by its container, so the same cover works at any scale.
 */
export const Cover = memo(function Cover({ book, draw = false }: { book: Book; draw?: boolean }) {
  const ink = useInk(book.id);
  // The longest word has to fit on a line, and the whole title in four.
  const title = shortTitle(book.title);
  const word = Math.max(...title.split(/\s+/).map((w) => w.length));
  const size = Math.max(8.4, Math.min(18, 116 / word, 62 / Math.sqrt(title.length)));
  return (
    <div className="cover" style={{ background: ink.bg, color: ink.fg }}>
      <div className="cover-type">
        <p className="cover-title" style={{ fontSize: `${size.toFixed(1)}cqw` }}>
          {title}
        </p>
        {book.author && <p className="cover-author">{lastName(book.author)}</p>}
      </div>
      <div className="cover-plate">
        <Plate book={book} reveal={draw} />
      </div>
    </div>
  );
});

/** A cover has room for the title, not what follows the colon. */
export const shortTitle = (t: string) => {
  const head = t.split(/:\s|\s[(\u2013\u2014-]\s?/)[0].trim();
  return head.length >= 3 ? head : t;
};
