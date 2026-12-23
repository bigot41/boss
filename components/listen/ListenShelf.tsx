"use client";

import Link from "@/components/ui/AppLink";
import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ChevronDown, CloudDownload, Play, Plus, X } from "lucide-react";
import { TopBar } from "@/components/ui/TopBar";
import { MobileTabBar } from "@/components/ui/MobileTabBar";
import { OfflineStatus } from "@/components/ui/OfflineStatus";
import { sure } from "@/lib/question";
import { isOfflineMissing, useOfflineBooks } from "@/lib/offline-books";
import { blockText, type Article } from "@/lib/article";
import { bookKeys } from "@/lib/audio-cache";
import { driveBook } from "@/lib/drive";
import { useInk } from "@/components/ui/useInk";
import { applySettings } from "@/lib/settings";
import { loadDoc, saveDoc, useStore, type LibraryItem } from "@/lib/store";
import { fetchText, watchShelf } from "@/lib/sync";
import { markListen, planBook, recordBook, useListen, voiceFor } from "@/components/reader/Listen";
import { voiceKey } from "@/lib/audio-cache";

const PLAN_CACHE_MAX = 16;
const planCache = new Map<string, ReturnType<typeof planBook>>();
const statsCache = new Map<string, Stats>();
const CHAPTER_INITIAL = 50;
const CHAPTER_MORE = 100;

/** Same book, same text, same voice, same key setting: same plan. (A Together key changes the clip keys.) */
function planKey(a: Article, vk: string) {
  let chars = 0;
  for (const b of a.blocks) chars += blockText(b).length;
  return `${a.id}:${a.blocks.length}:${chars}:${vk}:-`;
}

function cachedPlan(a: Article, vk: string) {
  const k = planKey(a, vk);
  let p = planCache.get(k);
  if (!p) {
    p = planBook(a);
    if (planCache.size >= PLAN_CACHE_MAX) {
      const oldest = planCache.keys().next().value;
      if (oldest !== undefined) planCache.delete(oldest);
    }
    planCache.set(k, p);
  }
  return p;
}

/** Yield to paint/input before heavy planning work on long books. */
function yieldIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => resolve(), { timeout: 120 });
    else setTimeout(resolve, 0);
  });
}

/**
 * Local add-on: the Listen shelf. Every book you listen to, with how much is
 * recorded (here and in Drive), how far you've listened, its voice and its
 * chapters. Download records the rest and keeps it on this device for offline.
 */

type Chapter = { block: string; title: string; total: number; here: number };
type Stats = { total: number; here: number; drive: number | null; chapters: Chapter[] };

async function textOf(id: string): Promise<Article | null> {
  const a = await loadDoc(id);
  if (a) return a;
  const b = await fetchText(id);
  if (b) void saveDoc(b);
  return b;
}

/** Without Drive (while downloading): only this device's counts, Drive's kept from before. */
async function statsOf(a: Article, withDrive = true, before?: Stats | null): Promise<Stats> {
  // Start cache/Drive I/O first so it overlaps with yielding and book planning.
  const io = Promise.all([bookKeys(a.id), withDrive ? driveBook(a.id) : Promise.resolve(null)]);
  const vk = voiceKey(voiceFor(a.id));
  const k = planKey(a, vk);
  let plan = planCache.get(k);
  if (!plan) {
    await yieldIdle();
    plan = cachedPlan(a, vk);
  }
  const [here, drive] = await io;
  // Chapters are the h2s (or h3s when a text has none).
  const level = a.blocks.some((b) => b.type === "h2") ? "h2" : "h3";
  const chapterOf = new Map<string, number>();
  const chapters: Chapter[] = [];
  for (const b of a.blocks) {
    if (b.type === level) chapters.push({ block: b.id, title: blockText(b).trim() || "Untitled", total: 0, here: 0 });
    if (chapters.length) chapterOf.set(b.id, chapters.length - 1);
  }
  let h = 0;
  let d = 0;
  for (const it of plan.items) {
    const has = here.has(it.key);
    if (has) h++;
    if (drive?.has(it.key)) d++;
    const c = chapterOf.get(it.block);
    if (c !== undefined) {
      chapters[c].total++;
      if (has) chapters[c].here++;
    }
  }
  const out: Stats = { total: plan.items.length, here: h, drive: drive ? d : withDrive ? null : (before?.drive ?? null), chapters };
  statsCache.set(`${a.id}:${vk}`, out);
  return out;
}

const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);

function Row({ item }: { item: LibraryItem }) {
  const progress = useStore((s) => s.progress[item.id]);
  const shelve = useStore((s) => s.shelve);
  const online = useOfflineBooks((s) => s.online);
  const offlineReady = useOfflineBooks((s) => s.ready);
  const savedIds = useOfflineBooks((s) => s.savedIds);
  const offlineMissing = isOfflineMissing(item.id, online, offlineReady, savedIds);
  const [recBook, recLocal, recTotal, recEnd] = useListen(useShallow((s) => [s.recBook, s.local ?? 0, s.total ?? 0, !!s.recEnd] as const));
  const rec = recBook === item.id ? { local: recLocal, total: recTotal, end: recEnd } : null;
  const busyElse = !!recBook && recBook !== item.id && !recEnd;
  const voice = item.listen?.voice ?? voiceFor(item.id);
  const statsKey = `${item.id}:${voiceKey(voice)}`;
  const [article, setArticle] = useState<Article | null | undefined>(undefined);
  const [stats, setStats] = useState<Stats | null>(() => statsCache.get(statsKey) ?? null);
  const [open, setOpen] = useState(false);
  const [shownChapters, setShownChapters] = useState(CHAPTER_INITIAL);
  const [note, setNote] = useState<string>();

  useEffect(() => {
    let live = true;
    const cached = statsCache.get(statsKey);
    if (cached) setStats(cached);
    void textOf(item.id).then((a) => {
      if (!live) return;
      setArticle(a);
      if (a) void statsOf(a).then((s) => live && setStats(s));
    });
    return () => {
      live = false;
    };
  }, [item.id, item.listen?.voice.id, statsKey]);

  // While this book records, refresh the counts now and then.
  const mine = recBook === item.id;
  useEffect(() => {
    if (!article || !mine) return;
    const t = setTimeout(() => void statsOf(article, recEnd, stats).then(setStats), recEnd ? 0 : 1500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [article, mine, recLocal, recEnd]);

  const browserOnly = voice.engine === "browser";
  const edgeStream = voice.engine === "edge";
  const streamOnly = browserOnly || edgeStream;
  const here = stats?.here ?? 0;
  const total = stats?.total ?? 0;
  const done = total > 0 && here >= total;
  const running = !!rec && !rec.end;
  const readPct = progress ? Math.round(progress.pct * 100) : 0;
  const ink = useInk(item.id);

  function download() {
    if (!article || streamOnly) return;
    setNote(undefined);
    if (recordBook(article) === "device") setNote("This voice is streamed only and can't be saved offline. Pick a recorded voice in the reader first.");
  }

  return (
    <li className={`relative overflow-hidden rounded-2xl border border-rule bg-raised pl-5 pr-4 py-3.5 shadow-card ${offlineMissing ? "opacity-60" : ""}`}>
      <span aria-hidden className="absolute inset-y-0 left-0 w-2" style={{ background: ink.bg }} />
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 text-[17px] font-bold leading-[1.15] tracking-[-0.015em] text-ink">{item.title}</div>
          <div className="mt-0.5 text-[13px] text-ink-3">
            {[item.author, voice.label].filter(Boolean).join(" · ")}
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[12px] tabular-nums text-ink-3" aria-live="polite">
            <span className="inline-flex items-center gap-2 text-ink-2">
              <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-sunk" aria-hidden>
                <span className="block h-full rounded-full bg-[var(--rubric)]" style={{ width: `${Math.min(100, readPct)}%` }} />
              </span>
              <span className="font-medium">Read {readPct}%</span>
            </span>
            {offlineMissing || article === null ? (
              <span className="inline-flex items-center rounded-full bg-sunk px-2.5 py-0.5 font-medium text-ink-2">Not downloaded</span>
            ) : !stats ? (
              <span className="inline-flex items-center rounded-full bg-sunk px-2.5 py-0.5">Counting…</span>
            ) : browserOnly ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-sunk px-2.5 py-0.5 text-good">
                <span className="size-1.5 rounded-full bg-good" aria-hidden /> Device voice · offline
              </span>
            ) : edgeStream ? (
              <span className="inline-flex items-center rounded-full bg-sunk px-2.5 py-0.5 text-ink-2">Streamed · Edge</span>
            ) : (
              <>
                <span className={`inline-flex items-center gap-1 rounded-full bg-sunk px-2.5 py-0.5 ${done ? "text-good font-medium" : "text-ink-2"}`}>
                  {done && <span className="size-1.5 rounded-full bg-good" aria-hidden />}
                  Device {pct(here, total)}%
                </span>
                {stats.drive !== null && (
                  <span className="inline-flex items-center rounded-full bg-sunk px-2.5 py-0.5 text-ink-2">
                    Drive {pct(stats.drive, total)}%
                  </span>
                )}
              </>
            )}
          </div>
          {running && rec.total > 0 && (
            <div
              className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-sunk"
              role="progressbar"
              aria-label="Download progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct(rec.local, rec.total)}
            >
              <div className="h-full bg-[var(--rubric)] transition-[width]" style={{ width: `${pct(rec.local, rec.total)}%` }} />
            </div>
          )}
          {note && <div className="mt-1.5 text-[13px] text-ink-3">{note}</div>}
        </div>
        <button
          onClick={() =>
            void sure({ title: "Take it off the Listen shelf?", body: `The saved audio of “${item.title}” stays.`, yes: "Take it off" }).then((yes) => yes && shelve(item.id, { listen: undefined }))
          }
          aria-label={`Take ${item.title} off the Listen shelf`}
          className="-mr-2 -mt-1 grid size-11 shrink-0 place-items-center rounded-full text-ink-3 transition-colors hover:bg-sunk hover:text-ink"
        >
          <X size={16} />
        </button>
      </div>
      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        {offlineMissing ? (
          <span className="inline-flex min-h-11 items-center gap-2 rounded-full bg-sunk px-4 text-[13.5px] font-medium text-ink-3">
            Not downloaded
          </span>
        ) : (
          <Link
            href={`/read/${item.id}?listen`}
            className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-full bg-[var(--rubric)] px-5 text-[14.5px] font-semibold text-rubric-fg shadow-card transition-[transform,opacity] hover:opacity-95 active:scale-[0.98] sm:min-h-10 sm:flex-initial"
          >
            <Play size={15} fill="currentColor" strokeWidth={0} /> {progress ? "Continue" : "Start"}
          </Link>
        )}
        {!offlineMissing && !streamOnly && article && (
          <button
            onClick={download}
            disabled={done || running || busyElse}
            className="inline-flex min-h-11 items-center gap-2 rounded-full border border-rule-strong bg-sunk px-3.5 text-[13.5px] font-medium text-ink-2 transition-colors hover:bg-rule hover:text-ink disabled:opacity-60 sm:min-h-10"
          >
            <CloudDownload size={15} />
            {done
              ? "Saved offline"
              : running
                ? `Downloading ${pct(rec.local, rec.total)}%`
                : busyElse
                  ? "Waiting…"
                  : rec?.end
                    ? `Retry ${total - here}`
                    : "Download"}
          </button>
        )}
        {!offlineMissing && !!stats?.chapters.length && (
          <button
            onClick={() =>
              setOpen((o) => {
                if (!o) setShownChapters(CHAPTER_INITIAL);
                return !o;
              })
            }
            aria-expanded={open}
            className="inline-flex min-h-11 items-center gap-1 rounded-full px-3.5 text-[13.5px] font-medium text-ink-2 transition-colors hover:bg-sunk hover:text-ink sm:min-h-10"
          >
            Chapters <ChevronDown size={15} className={`transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
          </button>
        )}
      </div>
      {open && stats && (
        <div className="mt-2.5 border-t border-rule">
          <ol className="divide-y divide-rule">
            {stats.chapters.slice(0, shownChapters).map((c) => (
              <li key={c.block} style={{ contentVisibility: "auto", containIntrinsicSize: "auto 46px" }}>
                <Link
                  href={`/read/${item.id}?listen=${encodeURIComponent(c.block)}`}
                  className="flex items-center gap-3 py-3 text-[14px] text-ink-2 transition-colors hover:text-ink"
                >
                  <Play size={13} className="shrink-0 text-ink-3" />
                  <span className="min-w-0 flex-1 truncate">{c.title}</span>
                  {!streamOnly && c.total > 0 && <span className="shrink-0 tabular-nums text-[12px] text-ink-3">{pct(c.here, c.total)}%</span>}
                </Link>
              </li>
            ))}
          </ol>
          {stats.chapters.length > shownChapters && (
            <button
              type="button"
              onClick={() => setShownChapters((n) => n + CHAPTER_MORE)}
              className="mt-1 flex h-10 w-full items-center justify-center rounded-xl text-[13.5px] font-medium text-ink-2 transition-colors hover:bg-sunk hover:text-ink"
            >
              Show more chapters ({stats.chapters.length - shownChapters} left)
            </button>
          )}
        </div>
      )}
    </li>
  );
}

export function ListenShelf() {
  const hydrate = useStore((s) => s.hydrate);
  const hydrated = useStore((s) => s.hydrated);
  const library = useStore((s) => s.library);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    hydrate();
    applySettings(useStore.getState().settings);
  }, [hydrate]);
  useEffect(() => watchShelf(), []);

  const shelf = useMemo(() => library.filter((x) => x.listen).sort((a, b) => (b.listen?.at ?? 0) - (a.listen?.at ?? 0)), [library]);
  const rest = useMemo(() => library.filter((x) => !x.listen).sort((a, b) => b.addedAt - a.addedAt), [library]);

  return (
    <div className="flex min-h-dvh flex-col bg-bg">
      <TopBar here="listen" />
      <main className="mx-auto w-full max-w-[720px] flex-1 px-4 pb-[calc(96px+env(safe-area-inset-bottom,0px))] pt-4 sm:px-8 sm:pb-16">
        <h1 className="shout text-[clamp(38px,7vw,64px)] text-ink">
          Listen
        </h1>
        <p className="mt-1 text-[14.5px] text-ink-3">Your audiobooks. Download a recorded voice to listen with no signal.</p>
        <OfflineStatus className="mt-2.5" />

        {!hydrated ? null : shelf.length === 0 ? (
          <p className="mt-8 text-[15px] text-ink-2">Nothing here yet. Add a book below, or press play in any book.</p>
        ) : (
          <ul className="mt-6 space-y-3">
            {shelf.map((x) => (
              <Row key={x.id} item={x} />
            ))}
          </ul>
        )}

        {hydrated && rest.length > 0 && (
          <section className="mt-10">
            <button onClick={() => setAdding((a) => !a)} aria-expanded={adding} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-rule bg-raised px-4 text-[14px] font-medium text-ink-2 hover:border-rule-strong hover:text-ink">
              <Plus size={16} /> Add a book <ChevronDown size={15} className={adding ? "rotate-180" : ""} />
            </button>
            {adding && (
              <ul className="mt-3 divide-y divide-rule rounded-2xl border border-rule">
                {rest.map((x) => (
                  <li key={x.id}>
                    <button onClick={() => markListen(x.id, voiceFor(x.id))} className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-[14px] text-ink-2 hover:bg-sunk hover:text-ink [@media(pointer:coarse)]:min-h-11">
                      <Plus size={14} className="shrink-0 text-ink-3" />
                      <span className="min-w-0 flex-1 truncate">{x.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </main>
      <MobileTabBar here="listen" />
    </div>
  );
}
