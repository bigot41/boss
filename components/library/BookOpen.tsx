"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, ArrowUpRight, ChevronDown, Headphones, PencilLine, Star, Trash2 } from "lucide-react";
import { pick } from "@/lib/question";
import { useStore } from "@/lib/store";
import { fmtMinutes, hash, hostOf, lookOf, tagsOf, TOPIC, TOPICS, type Book, type TopicKey } from "@/lib/library";
import { Cover, Glyph, Spine } from "./Book";
import { BookAudio } from "./BookAudio";

export type Origin = { el: HTMLElement; kind: "spine" | "cover" };

const ASPECT = 1.42;
const ease = "cubic-bezier(0.22, 1, 0.36, 1)"; // --ease-out
const easeInOut = "cubic-bezier(0.77, 0, 0.175, 1)";

type Geo = { W: number; H: number; D: number; wide: boolean; vw: number; vh: number };

function measure(book: Book): Geo {
  const vw = window.innerWidth, vh = window.innerHeight;
  const wide = vw >= 820;
  const W = Math.round(wide ? Math.min(340, (vw - 140) / 2, (vh - 96) / ASPECT) : Math.min(vw - 40, 360, (vh - 110) / ASPECT));
  const H = Math.round(W * ASPECT);
  const look = lookOf(book);
  return { W, H, D: Math.max(18, Math.round((look.w * H) / look.h)), wide, vw, vh };
}

const T = (x: number, y: number, s: number, z: number, ry: number, rx = 0, rz = 0) =>
  `translate3d(${x}px, ${y}px, 0) scale3d(${s}, ${s}, ${s}) translateZ(${z}px) rotateY(${ry}deg) rotateX(${rx}deg) rotateZ(${rz}deg)`;

/** The flight from the shelf (or the display) to your hands, as keyframes. */
function flight(g: Geo, o: Origin) {
  const r = o.el.getBoundingClientRect();
  const dx = r.left + r.width / 2 - g.vw / 2;
  const dy = r.top + r.height / 2 - g.vh / 2;
  const end = T(0, 0, 1, -g.D / 2, 0);
  if (o.kind === "spine") {
    const k = r.height / g.H;
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
    return [
      { offset: 0, transform: T(dx, dy, k, -g.W / 2, 90), easing: ease },
      // Tipped out from the top, toward you, as you would take it off a shelf.
      { offset: 0.2, transform: T(dx, dy - 22, k, -g.W / 2 + 70, 90, -7), easing: "cubic-bezier(0.45, 0, 0.2, 1)" },
      { offset: 0.62, transform: T(dx * 0.22, dy * 0.22 - 14, lerp(k, 1, 0.8), lerp(-g.W / 2, -g.D / 2, 0.6) + 40, 34, -5, -1.5), easing: ease },
      { offset: 1, transform: end },
    ];
  }
  const k = r.width / g.W;
  return [
    { offset: 0, transform: T(dx, dy, k, -g.D / 2, 0), easing: ease },
    { offset: 0.35, transform: T(dx * 0.6, dy * 0.6 - 30, k * 1.12, -g.D / 2 + 60, -16, 8, -2), easing: ease },
    { offset: 1, transform: end },
  ];
}

/**
 * A book, taken off the shelf. It comes out spine first, turns to show its
 * cover as it reaches you, and opens: a bookplate on the left, and on the
 * right what it is, how far you are, and the way in. From here it can be
 * renamed, moved to another topic, starred, or taken off the shelf. Esc puts it back.
 */
export function BookOpen({
  book,
  origin,
  owner,
  offlineMissing = false,
  onClose,
  onRead,
  onShelve,
  onRemove,
}: {
  book: Book;
  origin: Origin;
  owner: string;
  offlineMissing?: boolean;
  onClose: () => void;
  onRead: (b: Book, to?: string) => void;
  onShelve: (b: Book, patch: { topic?: TopicKey; favorite?: boolean; title?: string }) => void;
  onRemove: (b: Book) => void;
}) {
  const reduce = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [g, setG] = useState(() => measure(book));
  const [phase, setPhase] = useState<"in" | "open" | "out" | "leaving">("in");
  const [settled, setSettled] = useState(reduce);
  const [renaming, setRenaming] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [reformatMsg, setReformatMsg] = useState<string | null>(null);
  const [reformatting, setReformatting] = useState(false);
  const [coverMsg, setCoverMsg] = useState<string | null>(null);
  const [paintingCover, setPaintingCover] = useState(false);
  const bookRef = useRef<HTMLDivElement>(null);
  const shiftRef = useRef<HTMLDivElement>(null);
  const coverRef = useRef<HTMLDivElement>(null);
  const readRef = useRef<HTMLButtonElement>(null);
  const removeBtnRef = useRef<HTMLButtonElement>(null);
  const closing = useRef(false);
  const initialTransform = useRef(flight(g, origin)[0].transform);
  const look = lookOf(book);
  const t = TOPIC[book.topic];
  const shift = g.wide ? g.W / 2 : 0;
  const coverZ = `translateZ(${g.D / 2}px)`;

  // The book is out of its place while it's in your hands.
  useLayoutEffect(() => {
    const el = origin.el;
    el.style.visibility = "hidden";
    return () => {
      el.style.visibility = "";
    };
  }, [origin.el]);

  useLayoutEffect(() => {
    const b = bookRef.current!, c = coverRef.current!, s = shiftRef.current!;
    if (reduce) {
      setSettled(true);
      setPhase("open");
      return;
    }
    const fly = b.animate(flight(g, origin), { duration: origin.kind === "spine" ? 840 : 660, fill: "forwards" });
    // The cover starts to open just before the book lands, so the two read as one movement.
    const delay = origin.kind === "spine" ? 700 : 500;
    const opts: KeyframeAnimationOptions = { duration: 780, delay, easing: easeInOut, fill: "forwards" };
    const cAnim = c.animate([{ transform: `${coverZ} rotateY(0deg)` }, { transform: `${coverZ} rotateY(-180deg)` }], opts);
    const sAnim = s.animate([{ transform: "translateX(0px)" }, { transform: `translateX(${shift}px)` }], opts);
    const t1 = setTimeout(() => setPhase("open"), delay + 300);
    // Release WAAPI animations once settled and let JSX own the open transforms cleanly across resizes.
    const t2 = setTimeout(() => {
      if (closing.current) return;
      for (const anim of [fly, cAnim, sAnim]) {
        try {
          anim.commitStyles?.();
          anim.cancel();
        } catch {}
      }
      setSettled(true);
    }, delay + 800);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      fly.cancel();
      cAnim.cancel();
      sAnim.cancel();
    };
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onResize = () => setG(measure(book));
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, [book]);

  const close = useCallback(async () => {
    if (closing.current) return;
    closing.current = true;
    setPhase("out");
    const cur = measure(book);
    const curShift = cur.wide ? cur.W / 2 : 0;
    const curCoverZ = `translateZ(${cur.D / 2}px)`;
    const b = bookRef.current!, c = coverRef.current!, s = shiftRef.current!;
    if (reduce) return onClose();
    const opts: KeyframeAnimationOptions = { duration: 540, easing: easeInOut, fill: "forwards" };
    c.getAnimations().forEach((a) => a.commitStyles?.());
    c.animate([{ transform: `${curCoverZ} rotateY(-180deg)` }, { transform: `${curCoverZ} rotateY(0deg)` }], opts);
    s.animate([{ transform: `translateX(${curShift}px)` }, { transform: "translateX(0px)" }], opts);
    // Back to wherever it came from, measured again in case the shelf moved.
    const back = flight(cur, origin)
      .map((k) => ({ ...k, offset: 1 - k.offset }))
      .reverse()
      .map((k, i, all) => ({ ...k, easing: i < all.length - 1 ? ease : undefined }));
    const fly = b.animate(back, { duration: origin.kind === "spine" ? 760 : 600, delay: 360, fill: "forwards" });
    await fly.finished.catch(() => {});
    onClose();
  }, [book, onClose, origin, reduce]);

  useEffect(() => {
    if (phase === "open") readRef.current?.focus({ preventScroll: true });
  }, [phase]);

  useEffect(() => {
    if (!confirmRemove) return;
    const t = setTimeout(() => setConfirmRemove(false), 4000);
    const onDown = (e: PointerEvent) => {
      if (!removeBtnRef.current?.contains(e.target as Node)) setConfirmRemove(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setConfirmRemove(false);
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      clearTimeout(t);
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [confirmRemove]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [close]);

  const read = (to?: string) => {
    setPhase("leaving");
    setTimeout(() => onRead(book, to), reduce ? 0 : 360);
  };
  // Listening: from the saved place (its sentence too), or from the top when finished or never started.
  const saved = useStore((s) => s.progress[book.id]);
  const listenOn = useStore((s) => s.settings.listen);
  const listenHref = `/read/${book.id}?listen=${saved && book.pct > 0 && book.pct < 1 ? `${encodeURIComponent(saved.block)}${saved.off ? `&off=${saved.off}` : ""}` : "start"}`;

  const reading = book.pct > 0 && book.pct < 1;
  const host = hostOf(book.url);
  const plateNo = String((hash(book.id) % 900) + 100);
  const shelved = new Date(book.added).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

  const runReformat = async () => {
    if (reformatting) return;
    setReformatting(true);
    setReformatMsg("Re-formatting…");
    try {
      const { reformatBook } = await import("@/lib/reformat");
      const res = await reformatBook(book.id, {
        bypassCache: true,
        onProgress: (_, label) => label && setReformatMsg(label),
      });
      if (res.error) setReformatMsg(res.error);
      else setReformatMsg(res.dropped ? `Re-formatted (${res.dropped} unanchored removed)` : "Re-formatted · marks kept");
    } catch {
      setReformatMsg("Could not re-format.");
    } finally {
      setReformatting(false);
    }
  };

  const runNewCover = async () => {
    if (paintingCover) return;
    setPaintingCover(true);
    setCoverMsg("Painting…");
    try {
      const { regenerateCover } = await import("@/lib/covers");
      const res = await regenerateCover(book.id);
      if (res === "ok") setCoverMsg("Updated");
      else if (res === "signin") setCoverMsg("Sign in to paint covers.");
      else if (res === "rest") {
        // Cloudflare's free allowance starts again at 00:00 UTC.
        const at = new Date(new Date().setUTCHours(24, 0, 0, 0)).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        setCoverMsg(`No free covers left today, so this one stays. Try again after ${at}.`);
      }
      else setCoverMsg("Could not paint cover");
    } catch {
      setCoverMsg("Could not paint cover");
    } finally {
      setPaintingCover(false);
    }
  };

  return createPortal(
    <div className="ob-stage" data-phase={phase} role="dialog" aria-modal aria-label={book.title}>
      <div className="ob-backdrop" onClick={close} />
      <div className="ob-world">
        <div ref={shiftRef} className="ob-shift" style={settled ? { transform: `translateX(${shift}px)` } : undefined}>
          <div
            ref={bookRef}
            className="ob-book"
            style={{ width: g.W, height: g.H, marginLeft: -g.W / 2, marginTop: -g.H / 2, transform: settled ? T(0, 0, 1, -g.D / 2, 0) : initialTransform.current, ["--c" as string]: look.color }}
          >
            {/* The back board, the spine, and the edges of the pages. Separated by >=1px from the page plane so Chromium 3D BSP never clips the spread. */}
            <div className="ob-face ob-back" style={{ transform: `rotateY(180deg) translateZ(${g.D / 2 + 1}px)`, background: look.color, visibility: settled && phase === "open" ? "hidden" : undefined }} />
            <div className="ob-face ob-spine" style={{ width: g.D, left: (g.W - g.D) / 2, transform: `rotateY(-90deg) translateZ(${g.W / 2 + 1}px)`, visibility: settled && phase === "open" ? "hidden" : undefined }}>
              <div style={{ transform: `scale(${g.H / look.h})`, transformOrigin: "0 0", width: look.w, height: look.h }}>
                <Spine book={book} />
              </div>
            </div>
            <div className="ob-face ob-edge" style={{ width: Math.max(4, g.D - 10), height: g.H - 8, top: 4, left: (g.W - g.D + 6) / 2, transform: `rotateY(90deg) translateZ(${g.W / 2 - 4}px)` }} />
            <div className="ob-face ob-edge is-top" style={{ width: g.W - 6, height: Math.max(4, g.D - 10), left: 2, top: (g.H - g.D + 6) / 2, transform: `rotateX(90deg) translateZ(${g.H / 2 - 4}px)` }} />
            <div className="ob-face ob-edge is-top" style={{ width: g.W - 6, height: Math.max(4, g.D - 10), left: 2, top: (g.H - g.D + 6) / 2, transform: `rotateX(-90deg) translateZ(${g.H / 2 - 4}px)` }} />

            {/* The inside of the back board, a little larger than the pages. */}
            <div className="ob-face ob-board" style={{ left: 1, width: g.W - 1, transform: `translateZ(${g.D / 2 - 10}px)`, background: look.color }} />
            {/* The first page. */}
            <div className="ob-face ob-page" style={{ width: g.W - 10, height: g.H - 12, top: 6, left: 2, transform: `translateZ(${g.D / 2 - 2}px)` }}>
              <div className="ob-page-in scroll-thin">
                <div className="ob-kicker">
                  {/* The topic it is shelved under, and the way to move it: one chip. */}
                  <button
                    type="button"
                    className="ob-chip"
                    style={{ ["--c" as string]: t.shades[0] }}
                    data-tip="Move to another topic"
                    aria-label={`Topic: ${t.name}. Move to another.`}
                    aria-haspopup="dialog"
                    onClick={() =>
                      void pick<TopicKey>({
                        title: "Move to",
                        options: TOPICS.map((x) => ({ value: x.key, label: x.name, icon: <Glyph k={x.key} size={22} /> })),
                        current: book.topic,
                      }).then((topic) => topic && onShelve(book, { topic }))
                    }
                  >
                    <Glyph k={t.key} size={15} />
                    <span>{t.name}</span>
                    <ChevronDown size={13} strokeWidth={2.2} className="ob-chip-caret" aria-hidden />
                  </button>
                  <span className="ob-tools">
                    {!confirmRemove && (
                      <>
                        <button
                          type="button"
                          className="ob-icon"
                          aria-pressed={book.favorite}
                          aria-label={book.favorite ? "Remove from favourites" : "Add to favourites"}
                          data-tip={book.favorite ? "Favourite" : "Add to favourites"}
                          onClick={() => onShelve(book, { favorite: !book.favorite })}
                        >
                          <Star size={15} fill={book.favorite ? "currentColor" : "none"} />
                        </button>
                        <button type="button" className="ob-icon" aria-label="Rename" data-tip="Rename" onClick={() => setRenaming(true)}>
                          <PencilLine size={14} />
                        </button>
                      </>
                    )}
                    <button
                      ref={removeBtnRef}
                      type="button"
                      className={confirmRemove ? "ob-icon is-confirm" : "ob-icon"}
                      aria-label={confirmRemove ? "Confirm remove from library" : "Remove from the library"}
                      data-tip={confirmRemove ? "Tap again to remove" : "Remove from the library"}
                      onClick={() => {
                        if (!confirmRemove) return setConfirmRemove(true);
                        setConfirmRemove(false);
                        onRemove(book);
                      }}
                    >
                      <Trash2 size={14} />
                      {confirmRemove && <span>Remove?</span>}
                    </button>
                  </span>
                </div>
                {renaming ? (
                  <TitleField
                    title={book.title}
                    onDone={(title) => {
                      setRenaming(false);
                      if (title && title !== book.title) onShelve(book, { title });
                    }}
                  />
                ) : (
                  <h2 className="ob-title">
                    <button type="button" className="ob-title-btn" data-tip="Rename" onClick={() => setRenaming(true)}>
                      {book.title}
                    </button>
                  </h2>
                )}
                <p className="ob-author">
                  {book.author}
                  <span className="ob-meta">
                    {book.year ? `${book.year} · ` : ""}
                    {fmtMinutes(book.minutes)}
                  </span>
                </p>
                {book.dek && <p className="ob-dek">{book.dek}</p>}
                {(tagsOf(book).length > 0 || book.tags.length > 0 || book.agent) && (
                  <p className="ob-tags">
                    {tagsOf(book).map((x) => (
                      <span key={x.key}>
                        <Glyph k={x.key} size={15} /> {x.label}
                      </span>
                    ))}
                    {book.agent && (
                      <span>
                        <Glyph k="agent" size={15} /> Shelved by your agent
                      </span>
                    )}
                    {book.tags.map((x) => (
                      <span key={x} className="is-word">
                        {x}
                      </span>
                    ))}
                  </p>
                )}
                <div className="ob-progress">
                  <span className="ob-bar" aria-hidden>
                    <span style={{ width: `${Math.round(book.pct * 100)}%` }} />
                  </span>
                  <span>
                    {book.pct >= 1 ? "Read" : reading ? `${Math.round(book.pct * 100)}% read` : "Not started"}
                    {book.highlights > 0 && ` · ${book.highlights} highlight${book.highlights === 1 ? "" : "s"}`}
                  </span>
                </div>
                <BookAudio id={book.id} />
                <div className="ob-actions">
                  {offlineMissing ? (
                    <span className="inline-flex h-11 items-center justify-center rounded-full bg-sunk px-5 text-[14px] font-medium text-ink-3">
                      Not downloaded
                    </span>
                  ) : (
                    <>
                      <button ref={readRef} type="button" onClick={() => read()} className="ob-read">
                        {book.pct >= 1 ? "Read again" : reading ? "Continue reading" : "Start reading"}
                        <ArrowRight size={16} />
                      </button>
                      {listenOn && (
                        <button type="button" onClick={() => read(listenHref)} className="ob-read ob-listen">
                          <Headphones size={16} />
                          {book.pct >= 1 ? "Listen again" : reading ? "Resume listening" : "Listen"}
                        </button>
                      )}
                    </>
                  )}
                  <div className="ob-sub">
                    <span className="flex flex-wrap items-center gap-3">
                      {book.url && (
                        <a href={book.url} target="_blank" rel="noreferrer" className="ob-link">
                          {host} <ArrowUpRight size={13} />
                        </a>
                      )}
                      <button type="button" onClick={() => void runNewCover()} disabled={paintingCover} className="ob-link">
                        {paintingCover ? "Painting…" : "New cover"}
                      </button>
                      <button type="button" onClick={() => void runReformat()} disabled={reformatting} className="ob-link">
                        {reformatting ? (reformatMsg ?? "Re-formatting…") : "Re-format"}
                      </button>
                      {!paintingCover && coverMsg && <span role="status" className="text-[13px] text-ink">{coverMsg}</span>}
                      {!reformatting && reformatMsg && <span className="text-[12px] text-ink-3">{reformatMsg}</span>}
                    </span>
                    <button type="button" onClick={close} className="ob-link shrink-0 whitespace-nowrap">
                      Put it back <kbd className="[@media(pointer:coarse)]:hidden">Esc</kbd>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* The front board: the cover outside, a bookplate inside. */}
            <div ref={coverRef} className="ob-cover" style={{ transform: settled ? `${coverZ} rotateY(-180deg)` : `${coverZ} rotateY(0deg)` }}>
              <div className="ob-face ob-cover-front">
                <Cover book={book} draw />
              </div>
              <div className="ob-face ob-cover-inside" style={{ ["--c" as string]: look.color, ["--c2" as string]: t.shades[3] }}>
                {/* A bookplate pasted inside the cover: whose it is, and when it was shelved. */}
                <div className="ex-libris">
                  <div className="ex-art">
                    <Glyph k={t.key} size={60} />
                  </div>
                  <p className="ex-head">From the library of</p>
                  <p className="ex-name">{owner}</p>
                  <span className="ex-rule" aria-hidden />
                  <p className="ex-meta">
                    No. {plateNo}
                    {book.added ? ` · ${shelved}` : ""}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

/** The title, as a field: Enter or leaving it keeps the new name, Esc keeps the old one. */
function TitleField({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v === null ? null : v.replace(/\s+/g, " ").trim().slice(0, 300));
  };

  useLayoutEffect(() => {
    const el = ref.current!;
    el.focus({ preventScroll: true });
    el.select();
  }, []);

  return (
    <textarea
      ref={ref}
      className="ob-title ob-title-field"
      defaultValue={title}
      rows={1}
      aria-label="Title"
      spellCheck={false}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          finish(e.currentTarget.value);
        } else if (e.key === "Escape") {
          // Esc here puts the name back, not the book.
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}
