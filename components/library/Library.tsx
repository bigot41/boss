"use client";

import dynamic from "next/dynamic";
import { pick } from "@/lib/question";
import { useAuth } from "@/lib/auth";
import { navigate } from "@/lib/route";
import { startTransition, useCallback, useEffect, useMemo, useRef, useState, ViewTransition } from "react";
import { ArrowDownUp, ChevronLeft, ChevronRight, LayoutGrid, Library as LibraryIcon, Search, X } from "lucide-react";
import { TopBar } from "@/components/ui/TopBar";
import { MobileTabBar } from "@/components/ui/MobileTabBar";
import { OfflineStatus } from "@/components/ui/OfflineStatus";
import { readingMinutes, tidyTitle } from "@/lib/article";
import { bylineOf } from "@/lib/book-name";
import { forgetCover, paintAll } from "@/lib/covers";
import { SORTS, sortBooks, TAGS, TOPIC, TOPICS, topicOf, type Book, type Sort, type TagKey, type Topic, type TopicKey } from "@/lib/library";
import { useLibraryPrefs } from "@/lib/library-prefs";
import { isOfflineMissing, useOfflineBooks } from "@/lib/offline-books";
import { applySettings } from "@/lib/settings";
import { backfill } from "@/lib/shelving";
import { useStore } from "@/lib/store";
import { watchShelf } from "@/lib/sync";
import { AddButton } from "./AgentMarks";
import type { Wave } from "./Arrivals";
import { Glyph } from "./Book";
import { BookOpen, type Origin } from "./BookOpen";
import { MobileBookList } from "./MobileBookList";
import { Shelf } from "./Shelf";
import { TopicGrid, TopicPage } from "./Topics";
import "./library.css";

const AddPanel = dynamic(() => import("./AddPanel").then((m) => m.AddPanel), { ssr: false });
const Arrivals = dynamic(() => import("./Arrivals").then((m) => m.Arrivals), { ssr: false });

type View = "shelf" | "topics";

const SEEN_KEY = "gloss:library-seen";
/** Samples stay on the shelf until it has this many texts of your own, or for good once opened, unless taken off. */

/**
 * Your library: everything on your shelf, sorted onto topics. The bookcase
 * arranges by topic, recency, colour or length; the topics view opens each
 * subject into a display of covers. Any book comes off the shelf into your
 * hands, and from there into the reader. New texts, yours or your agent's,
 * drop onto the shelf as they arrive.
 */
export function Library() {
  const first = useAuth((s) => s.first);
  const full = useAuth((s) => s.full);
  const online = useOfflineBooks((s) => s.online);
  const offlineReady = useOfflineBooks((s) => s.ready);
  const savedIds = useOfflineBooks((s) => s.savedIds);
  const hydrate = useStore((s) => s.hydrate);
  const hydrated = useStore((s) => s.hydrated);
  const library = useStore((s) => s.library);
  const progress = useStore((s) => s.progress);
  const highlights = useStore((s) => s.highlights);
  const shelveItem = useStore((s) => s.shelve);
  const removeFromLibrary = useStore((s) => s.removeFromLibrary);
  const prefs = useLibraryPrefs();

  const [view, setView] = useState<View>("shelf");
  const [topic, setTopic] = useState<TopicKey | null>(null);
  const [only, setOnly] = useState<TopicKey | null>(null);
  const [tag, setTag] = useState<TagKey | null>(null);
  const [sort, setSort] = useState<Sort>("topic");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<{ id: string; origin: Origin } | null>(null);
  const [adding, setAdding] = useState(false);
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  const [phoneList, setPhoneList] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const known = useRef<Set<string> | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const update = () => setPhoneList(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    hydrate();
    applySettings(useStore.getState().settings);
    try {
      localStorage.setItem(SEEN_KEY, String(Date.now()));
    } catch {}
  }, [hydrate]);

  const [wave, setWave] = useState<Wave | null>(null);
  const waveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const closeWave = useCallback(() => {
    clearTimeout(waveTimer.current);
    setWave((w) => w && { ...w, leaving: true });
    waveTimer.current = setTimeout(() => setWave(null), 240);
  }, []);
  // Leaving the screen ends the card: its timer stops with the screen, so it would otherwise wait there for good.
  useEffect(
    () => () => {
      clearTimeout(waveTimer.current);
      setWave(null);
      known.current = null;
    },
    []
  );

  // Signed in, the shelf is checked every few seconds while it's open, so an agent's saves arrive as you look.
  useEffect(() => watchShelf(), []);

  // The top bar frosts over once the page moves under it.
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const next = window.scrollY > 2;
      setScrolled((prev) => (prev === next ? prev : next));
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", on, { passive: true });
    return () => {
      window.removeEventListener("scroll", on);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  // Anything that lands on the shelf while you look (an import, a sync from your agent) drops in.
  useEffect(() => {
    if (!hydrated) return;
    const ids = new Set(library.map((x) => x.id));
    if (!known.current) {
      known.current = ids;
      return;
    }
    const added = [...ids].filter((id) => !known.current!.has(id));
    known.current = ids;
    if (!added.length) return;
    setFresh((f) => new Set([...f, ...added]));
    // Each arrival's own timer, so a quick run of imports never leaves the early ones marked.
    for (const id of added) setTimeout(() => setFresh((f) => (f.has(id) ? new Set([...f].filter((x) => x !== id)) : f)), 2600);

    // And they gather on the arrivals card: one card per run, kept open while more keep coming.
    const items = library.filter((x) => added.includes(x.id) && x.origin !== "sample");
    if (!items.length) return;
    const byAgent = items.find((x) => x.addedBy === "agent");
    setWave((w) => {
      const cur = w && !w.done && !w.leaving ? w : null;
      return { ids: [...(cur?.ids ?? []), ...items.map((x) => x.id)], agent: Boolean(cur?.agent || byAgent), via: cur?.via ?? byAgent?.addedVia, done: false };
    });
    // An agent's saves come in batches a few seconds apart; the run is over once it goes quiet.
    clearTimeout(waveTimer.current);
    waveTimer.current = setTimeout(() => {
      setWave((w) => w && { ...w, done: true });
      waveTimer.current = setTimeout(closeWave, 9000);
    }, byAgent ? 14_000 : 6000);
  }, [hydrated, library, closeWave]);

  // Texts shelved before the library existed are sorted onto topics the first time it opens.
  useEffect(() => {
    if (hydrated) void backfill(useStore.getState().library);
  }, [hydrated, library.length]);

  // Painted covers, when they're turned on: one at a time, for every sorted text without one.
  useEffect(() => {
    if (hydrated && prefs.paintedCovers) void paintAll(useStore.getState().library);
  }, [hydrated, prefs.paintedCovers, library]);

  const books = useMemo(() => {
    const read = (id: string) => (hydrated ? progress[id]?.pct ?? 0 : 0);
    const marks = (id: string) => (hydrated ? (highlights[id] ?? []).length : 0);
    const mine: Book[] = library.map((x) => ({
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
      pct: read(x.id),
      highlights: marks(x.id),
      added: x.addedAt,
      finished: x.finishedAt,
      image: x.image,
      cover: x.cover,
      agent: x.addedBy === "agent",
    }));
    return mine;
  }, [library, progress, highlights, hydrated]);

  const sorted = useMemo(() => sortBooks(books, sort), [books, sort]);

  const match = useCallback(
    (b: Book) => {
      const words = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
      const t = tag ? TAGS.find((x) => x.key === tag)! : null;
      return (!t || t.test(b)) && words.every((w) => `${b.title} ${b.author} ${TOPIC[b.topic].name} ${b.tags.join(" ")} ${b.year ?? ""}`.toLowerCase().includes(w));
    },
    [q, tag]
  );
  const shown = useMemo(() => new Set(sorted.filter((b) => (!only || b.topic === only) && match(b)).map((b) => b.id)), [sorted, only, match]);

  const topics = useMemo(
    () => TOPICS.map((t) => ({ topic: t, books: books.filter((b) => b.topic === t.key).sort((a, b) => b.added - a.added) })).filter((x) => x.books.length),
    [books]
  );

  const stats = useMemo(() => {
    const mins = books.reduce((n, b) => n + b.minutes, 0);
    return {
      count: books.length,
      topics: topics.filter((t) => t.topic.key !== "unsorted").length,
      hours: Math.max(1, Math.round(mins / 60)),
      reading: books.filter((b) => b.pct > 0 && b.pct < 1).length,
      read: books.filter((b) => b.pct >= 1).length,
    };
  }, [books, topics]);

  const offlineMissing = useMemo(() => {
    const out = new Set<string>();
    if (!online && offlineReady) {
      for (const b of books) if (isOfflineMissing(b.id, online, offlineReady, savedIds)) out.add(b.id);
    }
    return out;
  }, [books, online, offlineReady, savedIds]);

  const go = useCallback((to: { view: View; topic?: TopicKey | null }) => {
    startTransition(() => {
      setView(to.view);
      setTopic(to.topic ?? null);
      setQ("");
      if (to.view === "shelf") setTag(null);
    });
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }, []);

  // "/" to search, wherever you are; Esc steps back out of a topic.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // An open dialog has its own Esc.
      if (e.defaultPrevented || [...document.querySelectorAll("[aria-modal]")].some((d) => d.getClientRects().length)) return;
      if (open || adding || e.metaKey || e.ctrlKey || (e.target as HTMLElement).closest?.("input, textarea, select, [contenteditable]")) return;
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === "Escape") {
        // Local add-on: Esc steps out of a topic, then goes to the home page.
        if (topic) go({ view: "topics" });
        else navigate("/");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, adding, topic, go]);

  const read = useCallback((b: Book, to?: string) => {
    setOpen(null);
    navigate(to ?? `/read/${b.id}`);
  }, []);

  const openBook = open ? books.find((b) => b.id === open.id) ?? null : null;
  const owner = full || first || "Someone who reads";
  const T = topic ? TOPIC[topic] : null;
  const topicBooks = useMemo(() => (topic ? books.filter((b) => b.topic === topic).sort((a, b) => b.added - a.added).filter(match) : []), [topic, books, match]);
  const screen = topic ? `topic-${topic}` : view;

  const searchBox = (
    <label className="lib-search">
      <Search size={15} className="shrink-0 text-ink-4" aria-hidden />
      <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder={T ? `Search ${T.name}` : "Search the library"} aria-label="Search the library" />
      {q ? (
        <button type="button" aria-label="Clear search" onClick={() => setQ("")} className="grid size-5 place-items-center rounded-full text-ink-3 hover:bg-sunk [@media(pointer:coarse)]:-mr-2 [@media(pointer:coarse)]:size-10">
          <X size={13} />
        </button>
      ) : (
        <kbd className="max-sm:hidden [@media(pointer:coarse)]:hidden">/</kbd>
      )}
    </label>
  );

  const tagChips = (pool: Book[]) =>
    TAGS.map((t) => {
      const n = pool.filter(t.test).length;
      if (!n) return null;
      return (
        <Chip key={t.key} on={tag === t.key} onClick={() => setTag(tag === t.key ? null : t.key)}>
          <Glyph k={t.key} size={18} /> {t.label} <span className="lib-n">{n}</span>
        </Chip>
      );
    });

  return (
    <div className={`library relative z-[1] min-h-dvh`}>
      <div className="lib-top" data-scrolled={scrolled || undefined}>
        <TopBar here="library" onLibrary={() => (view === "shelf" && !topic ? navigate("/") : go({ view: "shelf" }))} />
      </div>

      <main className="mx-auto w-full max-w-[1180px] px-4 pb-[calc(96px+env(safe-area-inset-bottom,0px))] sm:px-8 sm:pb-32">
        {!T && (
          <section className="lib-hero">
            <div className="lib-hero-row">
              <div className="min-w-0">
                <h1 className="lib-title" style={{ ["--longest" as string]: Math.max(7, (first ?? "").length + 2) }}>
                  {first ? `${first}'s library` : "Your library"}
                </h1>
                {/* Its height is kept while the shelf is read, so the tools below never jump. */}
                <p className="lib-stats">
                  {hydrated && (
                    <>
                      <span>
                        <b>{stats.count}</b> {stats.count === 1 ? "text" : "texts"}
                      </span>
                      {stats.topics > 0 && (
                        <span>
                          <b>{stats.topics}</b> {stats.topics === 1 ? "topic" : "topics"}
                        </span>
                      )}
                      {stats.count > 0 && (
                        <span>
                          <b>{stats.hours}</b> {stats.hours === 1 ? "hour" : "hours"} of reading
                        </span>
                      )}
                      {stats.reading > 0 && (
                        <span>
                          <b>{stats.reading}</b> in progress
                        </span>
                      )}
                      {stats.read > 0 && (
                        <span>
                          <b>{stats.read}</b> read
                        </span>
                      )}
                    </>
                  )}
                </p>
              </div>
              <AddButton onClick={() => setAdding(true)} />
            </div>
            <OfflineStatus className="mt-3" />
          </section>
        )}

        {T ? (
          <div className="lib-tools is-topic">
            <button type="button" onClick={() => go({ view: "topics" })} className="lib-back">
              <ChevronLeft size={16} /> All topics
            </button>
            <AddButton compact onClick={() => setAdding(true)} />
          </div>
        ) : (
          <div className="lib-tools">
            <ViewSwitch view={view} onChange={(v) => go({ view: v })} />
            {searchBox}
            {view === "shelf" && (
              <div className="lib-sort max-sm:!hidden" role="radiogroup" aria-label="Arrange by">
                <span className="px-2 text-[12.5px] text-ink-4 max-md:hidden">Arrange by</span>
                {SORTS.map((s) => (
                  <button key={s.key} type="button" role="radio" aria-checked={sort === s.key} onClick={() => setSort(s.key)}>
                    {s.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {view === "shelf" && !T && (
          <ChipRow label="Filter">
            {/* On a phone, one chip in place of the row of four. */}
            <button
              type="button"
              className="lib-chip sm:hidden"
              aria-label={`Arrange by: ${SORTS.find((s) => s.key === sort)?.label}`}
              aria-haspopup="dialog"
              onClick={() =>
                void pick<typeof sort>({ title: "Arrange by", options: SORTS.map((s) => ({ value: s.key, label: s.label })), current: sort }).then((v) => v && setSort(v))
              }
            >
              <ArrowDownUp size={14} aria-hidden /> {SORTS.find((s) => s.key === sort)?.label}
            </button>
            <Chip on={!only && !tag} onClick={() => (setOnly(null), setTag(null))}>
              All <span className="lib-n">{books.length}</span>
            </Chip>
            {topics.map(({ topic: t, books: bs }) => (
              <Chip key={t.key} on={only === t.key} color={t.shades[0]} onClick={() => setOnly(only === t.key ? null : t.key)}>
                <Glyph k={t.key} size={18} /> {t.name} <span className="lib-n">{bs.length}</span>
              </Chip>
            ))}
            {TAGS.some((t) => books.some(t.test)) && <span aria-hidden className="mx-1.5 h-4 w-px shrink-0 self-center bg-rule-strong" />}
            {tagChips(books)}
          </ChipRow>
        )}

        <ViewTransition key={screen} enter="lib-enter" exit="lib-exit" default="none">
          <div className="lib-screen">
            {T ? (
              <TopicPage
                topic={T}
                books={topicBooks}
                offlineMissing={offlineMissing}
                savedIds={savedIds}
                offlineReady={offlineReady}
                tools={
                  <div className="lib-tools mt-8">
                    {searchBox}
                    <div className="lib-chips no-scrollbar">{tagChips(books.filter((b) => b.topic === T.key))}</div>
                  </div>
                }
                onOpen={(b, el) => setOpen({ id: b.id, origin: { el, kind: "cover" } })}
              />
            ) : view === "shelf" ? (
              <>
                {hydrated && (phoneList ? (
                  <MobileBookList
                    books={sorted}
                    shown={shown}
                    savedIds={savedIds}
                    offlineReady={offlineReady}
                    offlineMissing={offlineMissing}
                    onOpen={(b, el) => setOpen({ id: b.id, origin: { el, kind: "cover" } })}
                  />
                ) : (
                  <Shelf
                    books={sorted}
                    shown={shown}
                    sort={sort}
                    openId={open?.id ?? null}
                    fresh={fresh}
                    offlineMissing={offlineMissing}
                    onOpen={(b, el) => setOpen({ id: b.id, origin: { el, kind: "spine" } })}
                    onLabel={sort === "topic" ? (k) => go({ view: "topics", topic: k as TopicKey }) : undefined}
                  />
                ))}
                {hydrated && shown.size === 0 && books.length > 0 && (
                  <p className="py-6 text-center text-[14px] text-ink-3">Nothing on the shelves matches{q ? <> &ldquo;{q}&rdquo;</> : ""}.</p>
                )}
                {hydrated && books.length === 0 && (
                  <p className="mx-auto max-w-[30ch] py-16 text-center text-[15px] text-ink-3">Nothing here yet. Press Add to bring in a book, a PDF or a link.</p>
                )}
                {hydrated && !phoneList && books.length > 0 && (
                  <p className="lib-hint">
                    <span className="[@media(pointer:coarse)]:hidden">Click a spine to take it down. Arrow keys walk the shelf.</span>
                    <span className="hidden [@media(pointer:coarse)]:inline">Tap a spine to take it down.</span>
                  </p>
                )}
              </>
            ) : (
              <TopicGrid topics={topics} onPick={(t: Topic) => go({ view: "topics", topic: t.key })} />
            )}
          </div>
        </ViewTransition>
      </main>

      {open && openBook && (
        <BookOpen
          key={open.id}
          book={openBook}
          origin={open.origin}
          owner={owner}
          offlineMissing={offlineMissing.has(open.id)}
          onRead={read}
          onShelve={(b, patch) => shelveItem(b.id, patch)}
          onRemove={(b) => {
            setOpen(null);
            removeFromLibrary(b.id);
            void forgetCover(b.id);
          }}
          onClose={() => {
            const id = open.id;
            setOpen(null);
            requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-book="${id}"]`)?.focus({ preventScroll: true }));
          }}
        />
      )}

      {wave && (
        <Arrivals
          wave={wave}
          books={wave.ids.flatMap((id) => books.find((b) => b.id === id) ?? [])}
          onClose={closeWave}
          onShow={() => {
            closeWave();
            setAdding(false);
            setTag(null);
            setOnly(null);
            setSort("recent");
            go({ view: "shelf" });
          }}
          onRemove={() => {
            closeWave();
            if (open && wave.ids.includes(open.id)) setOpen(null);
            for (const id of wave.ids) {
              removeFromLibrary(id);
              void forgetCover(id);
            }
          }}
        />
      )}
      {adding && <AddPanel onClose={() => setAdding(false)} />}
      <MobileTabBar here="library" />
    </div>
  );
}

/**
 * Filters on one line, however many topics there are: the row scrolls, fades
 * at an edge with more beyond it, and offers an arrow there to page along.
 */
function ChipRow({ label, children }: { label: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ l: false, r: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () =>
      setEdges((e) => {
        const l = el.scrollLeft > 2;
        const r = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
        return e.l === l && e.r === r ? e : { l, r };
      });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    const mo = new MutationObserver(read);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    el.addEventListener("scroll", read, { passive: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
      el.removeEventListener("scroll", read);
    };
  }, []);
  const page = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * Math.max(200, ref.current.clientWidth * 0.6), behavior: "smooth" });
  return (
    <div className="lib-chip-row" data-l={edges.l || undefined} data-r={edges.r || undefined}>
      <div ref={ref} className="lib-chips no-scrollbar" role="group" aria-label={label}>
        {children}
      </div>
      <button type="button" className="lib-chip-page is-l" aria-label="Scroll filters left" tabIndex={-1} onClick={() => page(-1)}>
        <ChevronLeft size={15} />
      </button>
      <button type="button" className="lib-chip-page is-r" aria-label="Scroll filters right" tabIndex={-1} onClick={() => page(1)}>
        <ChevronRight size={15} />
      </button>
    </div>
  );
}

function Chip({ on, color, onClick, children }: { on: boolean; color?: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className="lib-chip" style={color ? { ["--c" as string]: color } : undefined}>
      {children}
    </button>
  );
}

function ViewSwitch({ view, onChange }: { view: View; onChange: (v: View) => void }) {
  return (
    <div className="lib-switch" role="radiogroup" aria-label="View" data-view={view}>
      <span className="lib-switch-pill" aria-hidden />
      <button type="button" role="radio" aria-checked={view === "shelf"} onClick={() => onChange("shelf")}>
        <LibraryIcon size={16} aria-hidden /> <span>Shelf</span>
      </button>
      <button type="button" role="radio" aria-checked={view === "topics"} onClick={() => onChange("topics")}>
        <LayoutGrid size={16} aria-hidden /> <span>Topics</span>
      </button>
    </div>
  );
}
