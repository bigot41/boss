"use client";

/**
 * Books and links that arrive from outside a screen, put on the shelf and opened.
 *
 * Ctrl+O (Cmd+O on a Mac) on any page but the home page, which has its own with a
 * fuller progress bar. In the Android app, also whatever another app shares to
 * Boss, and the phone's Back button.
 */

import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ImportResult } from "@/lib/import";
import { closeTop, native } from "@/lib/native";
import { hold } from "@/lib/release";
import { navigate, screenOf, useRoute } from "@/lib/route";
import { notesReady, useStore } from "@/lib/store";

export function OpenAnywhere() {
  const { path } = useRoute();
  const ref = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState<string | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    if (path === "/") return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "o") return;
      e.preventDefault();
      if (!busy.current) ref.current?.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [path]);

  const complain = (err: string) => {
    setNote(err);
    setTimeout(() => setNote(null), 6000);
  };

  const add = async (name: string, read: (lib: typeof import("@/lib/import"), says: (p: number, label?: string) => void) => Promise<ImportResult>) => {
    busy.current = true;
    setNote(`Opening ${name}`);
    try {
      const lib = await import("@/lib/import");
      const r = await read(lib, (p, label) => setNote(`${label ?? `Reading ${name}`}${p !== undefined ? ` ${Math.round(p * 100)}%` : ""}`));
      const err = r.ok ? await lib.keep(r.article, r.file) : r.error;
      if (err) return complain(err);
      setNote(null);
      if (r.ok) navigate(`/read/${r.article.id}`);
    } catch {
      complain(`Couldn't open ${name}.`);
    } finally {
      busy.current = false;
    }
  };
  const open = (f: File) => add(f.name, (lib, says) => lib.importFromFile(f, says, { progressive: true }));

  const take = useEffectEvent(async () => {
    if (busy.current) return;
    const s = await native()?.takeShared?.().catch(() => null);
    if (s?.error) return complain(s.error);
    if (s?.url) {
      const blob = await fetch(s.url).then((r) => (r.ok ? r.blob() : null), () => null);
      if (!blob) return complain(`Couldn't open ${s.name}.`);
      return open(new File([blob], s.name ?? "book", { type: s.type }));
    }
    const text = s?.text?.trim();
    if (!text) return;
    // Browsers share "Title https://..."; a passage with a link somewhere in it is the passage.
    const link = text.match(/https?:\/\/\S+/)?.[0];
    if (link && text.length - link.length < 200) return add(new URL(link).hostname.replace(/^www\./, ""), (lib, says) => lib.importFromUrl(link, says));
    return add("your text", async (lib) => lib.importFromText(text));
  });

  useEffect(() => {
    const app = native();
    if (!app) return;
    app.addListener?.("shared", () => void hold(take()));
    void hold(notesReady().then(() => take()));
    (window as unknown as { bossBack?: () => boolean }).bossBack = () => {
      const st = useStore.getState();
      return closeTop(screenOf(window.location.pathname) === "read" && Boolean(st.activeGloss || st.notebookOpen || st.focusMode || document.documentElement.classList.contains("gloss-picking")));
    };
  }, []);

  return (
    <>
      <input
        ref={ref}
        type="file"
        accept=".pdf,.epub,.docx,.txt,.md,.markdown,application/pdf,application/epub+zip,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void open(f);
          e.target.value = "";
        }}
      />
      {note && (
        <div role="status" className="fixed bottom-[calc(env(safe-area-inset-bottom)+88px)] left-1/2 z-[90] max-w-[90vw] -translate-x-1/2 truncate rounded-full bg-ink px-4 py-2 text-[13px] text-bg shadow-lg sm:bottom-[calc(env(safe-area-inset-bottom)+96px)]">
          {note}
        </div>
      )}
    </>
  );
}
