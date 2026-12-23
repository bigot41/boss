"use client";

import { useWear } from "@/components/ui/useInk";
import { useEffect } from "react";
import { Play } from "lucide-react";
import { useStore } from "@/lib/store";
import { chapterOf, clearLit, lightAt, sentenceBounds, startListening, useListen } from "./Listen";
import { useReader } from "./context";

export type Resume = { block: string; off?: number; n: number };

/**
 * Opened on a book that was left part-way: the sentence it was left at is lit in the text, and this card
 * (pinned above the question box until dismissed) offers to carry on by listening, keep reading, or start over.
 */
export function ResumeCard({ resume, onClose, onStartOver }: { resume: Resume; onClose: () => void; onStartOver: () => void }) {
  const { ix } = useReader();
  const listenOn = useStore((s) => s.settings.listen);
  const status = useListen((s) => s.status);
  const full = ix.texts.get(resume.block) ?? "";
  const { start, end } = sentenceBounds(full, resume.off ?? 0);
  const snippet = full.slice(start, end).trim();
  const chapter = chapterOf(ix, resume.block);

  // Light the sentence once the page has settled at the saved spot; a tap anywhere else puts the light out.
  useEffect(() => {
    let raf2 = 0;
    const light = () => lightAt(resume.block, resume.off ?? 0);
    const raf1 = requestAnimationFrame(() => (raf2 = requestAnimationFrame(light)));
    const away = (e: PointerEvent) => !(e.target as HTMLElement).closest("[data-resume]") && clearLit();
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("gloss:settled", light);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("gloss:settled", light);
      clearLit();
    };
  }, [resume.block, resume.off]);

  const worn = useWear(ix.article.id);

  // Something else started the voice: the card has done its job.
  useEffect(() => {
    if (status !== "idle") onClose();
  }, [status, onClose]);

  return (
    <div
      data-resume
      role="region"
      aria-label="Where you left off"
      className={`fixed inset-x-3 bottom-[var(--dock-b)] z-[48] mx-auto max-w-[460px] ${worn.className} rounded-[22px] bg-lens p-3.5 text-lens-fg shadow-pop ring-1 ring-black/5`}
      style={{ ...worn.style, animation: "rise 0.45s var(--ease-spring) both" }}
    >
      <p className="text-[12.5px] tabular-nums ">
        <span className="font-medium ">Where you left off</span> · {chapter ? `${chapter} · ` : ""}¶{resume.n} of {ix.byNumber.size}
      </p>
      {snippet && <p className="mt-1.5 line-clamp-2 font-serif text-[14.5px] leading-snug ">“{snippet}”</p>}
      {listenOn && (
        <button
          type="button"
          onClick={() => {
            clearLit();
            onClose();
            startListening(ix, resume.block, undefined, resume.off);
          }}
          className="mt-2.5 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[var(--rubric)] text-[15px] font-medium text-rubric-fg transition-transform active:scale-[0.98]"
        >
          <Play size={17} fill="currentColor" strokeWidth={0} /> Resume listening
        </button>
      )}
      <div className="mt-2 flex gap-2">
        <button type="button" onClick={onClose} className={`h-11 flex-1 rounded-full text-[13.5px] font-medium transition-colors hover:bg-lens-hover ${listenOn ? "" : "bg-lens-hover"}`}>
          Keep reading
        </button>
        <button type="button" onClick={onStartOver} className="h-11 flex-1 rounded-full text-[13.5px]  transition-colors hover:bg-lens-hover">
          Start over
        </button>
      </div>
    </div>
  );
}
