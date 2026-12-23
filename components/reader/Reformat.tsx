"use client";

import { useEffect, useState } from "react";
import type { Article } from "@/lib/article";
import { CONTENTS_VERSION } from "@/lib/contents-check";
import { TYPOS_VERSION } from "@/lib/typo-check";
import type { UpgradeProgress } from "@/lib/upgrade";
import { loadDoc, loadPdf } from "@/lib/store";

type State =
  | { kind: "idle" }
  | { kind: "reformatting"; label: string }
  | { kind: "done"; message: string }
  | { kind: "error"; error: string };

/**
 * One quiet line under the byline: lay the book out again from its stored original
 * (or its blocks, when synced), keeping highlights, notes and the reading place.
 */
export function Reformat({ article }: { article: Article }) {
  const [hasPdf, setHasPdf] = useState(false);
  const [state, setState] = useState<State>({ kind: "idle" });
  const [upgrading, setUpgrading] = useState<UpgradeProgress | null>(null);
  // The retry state lives on the saved book; this copy is refreshed after each run so the button can appear.
  const [fresh, setFresh] = useState<{ id: string; meta: Article["formatMeta"] } | null>(null);
  // Once the text is replaced (a re-format, the rest of a long PDF), the article's own state is the newer one.
  const meta = fresh?.id === article.id && (fresh.meta?.at ?? 0) >= (article.formatMeta?.at ?? 0) ? fresh.meta : article.formatMeta;
  const ai = meta?.ai;
  const gaveUp = (m?: { attempts?: number }) => (m?.attempts ?? 0) >= 4; // MAX_ATTEMPTS in lib/format-hybrid.ts
  const contents = meta?.contents?.v === CONTENTS_VERSION ? meta.contents : undefined;
  const casesLeft = ai === "pending";
  const typos = meta?.typos?.v === TYPOS_VERSION ? meta.typos : undefined;
  const typosLeft = article.origin === "file" && !article.importState && !typos?.done;
  const contentsLeft = article.origin === "file" && !article.importState && !contents?.done;
  const paused = (casesLeft && gaveUp(meta)) || (typosLeft && gaveUp(typos)) || (contentsLeft && gaveUp(contents));
  // What is still to do; it changes when a step is finished, so the next one starts.
  const due = `${casesLeft && !gaveUp(meta) ? "cases" : ""}${typosLeft && !gaveUp(typos) ? "typos" : ""}${contentsLeft && !gaveUp(contents) ? "contents" : ""}`;
  // Books from the first smart import kept no cases, so finishing them means formatting them again.
  const legacyPending = !ai && Boolean(article.formatMeta?.pendingAi);
  const [polishing, setPolishing] = useState(false);
  // The typo pass takes minutes and may have been started by the import, so it reports by event.
  const [reading, setReading] = useState("");
  useEffect(() => {
    const said = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; label: string }>).detail;
      if (d.id === article.id) setReading(d.label);
    };
    window.addEventListener("gloss:polishing", said);
    return () => {
      window.removeEventListener("gloss:polishing", said);
      setReading("");
    };
  }, [article.id]);

  // The model pass over the import's uncertain calls runs here, in the background, whenever the book is open
  // with it still to do; it patches the book in place when the answers come (lib/format-hybrid.ts).
  // After a failed run it waits out its backoff, and after 4 failed runs it stops until the button is used.
  const runAi = async (manual: boolean) => {
    const { polishBook, dueForAuto } = await import("@/lib/format-hybrid");
    const m = (await loadDoc(article.id))?.formatMeta;
    const steps = [
      m?.ai === "pending" ? m : undefined,
      m?.typos?.v === TYPOS_VERSION ? (m.typos.done ? undefined : m.typos) : {},
      m?.contents?.v === CONTENTS_VERSION ? (m.contents.done ? undefined : m.contents) : {},
    ];
    if (!manual && !steps.some((s) => s && dueForAuto(s))) return;
    setPolishing(true);
    try {
      await polishBook(article.id, { manual });
    } catch {}
    setFresh({ id: article.id, meta: (await loadDoc(article.id))?.formatMeta });
    setPolishing(false);
  };
  useEffect(() => {
    if (!due) return;
    void runAi(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [due, article.id]);

  // Hard pages listed at import are read again in the background, and swap in as they arrive.
  useEffect(() => {
    if (!hasPdf || !article.upgrade?.length) return;
    let stop: (() => void) | undefined;
    let cancelled = false;
    void import("@/lib/upgrade").then(({ startUpgrade }) => {
      if (!cancelled) stop = startUpgrade(article.id, setUpgrading);
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [article.id, article.upgrade?.length, hasPdf]);

  useEffect(() => {
    let live = true;
    if (article.origin === "file") void loadPdf(article.id).then((b) => live && setHasPdf(Boolean(b)));
    return () => {
      live = false;
    };
  }, [article.id, article.origin]);

  if (article.origin === "sample") return null;

  const runReformat = async () => {
    setState({ kind: "reformatting", label: "Re-formatting layout…" });
    try {
      const { reformatBook } = await import("@/lib/reformat");
      const res = await reformatBook(article.id, {
        bypassCache: true,
        onProgress: (_, label) => label && setState({ kind: "reformatting", label }),
      });
      if (res.error) setState({ kind: "error", error: res.error });
      else setState({ kind: "done", message: `Layout reformatted${res.dropped > 0 ? ` · ${res.dropped} unanchored marks removed` : ""}.` });
    } catch {
      setState({ kind: "error", error: "Could not re-format this book." });
    }
  };

  const loadingRest = Boolean(article.importState);
  const link = "font-medium text-ink-2 underline decoration-rule-strong underline-offset-4 transition-colors hover:text-ink";

  return (
    <div className="focus-hide mt-3 text-[13px] leading-snug text-ink-3" aria-live="polite">
      {state.kind === "idle" && upgrading?.active && (
        <p className="animate-pulse">{`Improving tables and columns, ${upgrading.done} of ${upgrading.total} ${upgrading.total === 1 ? "page" : "pages"}…`}</p>
      )}
      {state.kind === "idle" && !upgrading?.active && (polishing || reading) && <p className="animate-pulse">{reading || "Checking headings with AI…"}</p>}
      {state.kind === "idle" && !upgrading?.active && !polishing && !reading && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {loadingRest ? (
            <span className="cursor-not-allowed text-ink-4" title="Available once the rest of the book has loaded.">
              Re-format layout
            </span>
          ) : paused ? (
            <button type="button" onClick={() => void runAi(true)} className={link}>
              Finish AI formatting
            </button>
          ) : (
            <button type="button" onClick={() => void runReformat()} className={link}>
              {legacyPending ? "Finish AI formatting" : "Re-format layout"}
            </button>
          )}
        </p>
      )}
      {state.kind === "reformatting" && <p className="animate-pulse">{state.label}</p>}
      {state.kind === "done" && (
        <p className="flex flex-wrap items-center gap-2">
          <span>{state.message}</span>
          <button type="button" onClick={() => setState({ kind: "idle" })} className={link}>
            Done
          </button>
        </p>
      )}
      {state.kind === "error" && (
        <p>
          <span className="text-rubric-text">{state.error}</span>{" "}
          <button type="button" onClick={() => setState({ kind: "idle" })} className={link}>
            Back
          </button>
        </p>
      )}
    </div>
  );
}
