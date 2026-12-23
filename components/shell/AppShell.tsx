"use client";

import dynamic from "next/dynamic";
import { Activity, useEffect, useLayoutEffect, useState } from "react";
import { Landing } from "@/components/landing/Landing";
import { Library } from "@/components/library/Library";
import { ListenShelf } from "@/components/listen/ListenShelf";
import { Offline } from "@/components/Offline";
import { AiKeyHost } from "@/components/ui/AiKeyHost";
import { Asker } from "@/components/ui/Asker";
import { NotSaved } from "@/components/ui/OfflineStatus";
import { OpenAnywhere } from "@/components/OpenAnywhere";
import { Reader } from "@/components/reader/Reader";
import { loadAuth, rememberedName, useAuth } from "@/lib/auth";
import { bookIdOf, scrollFor, screenOf, useRoute, type Screen } from "@/lib/route";
import { applySettings } from "@/lib/settings";
import { currentBookId, primeDoc, useStore } from "@/lib/store";

const ClerkLate = dynamic(() => import("@/components/account/ClerkLate"), { ssr: false });

// Opened straight into a book: ask for its text now, while the page is still being put together.
if (typeof window !== "undefined") {
  const id = bookIdOf(window.location.pathname);
  if (id) primeDoc(id);
}

/** The book being read is the one most likely to be opened next: have its text in hand. */
function primeCurrent() {
  const id = currentBookId();
  if (id) primeDoc(id);
}

/** Parts that open on a tap. Fetched ahead so the tap is instant, and so they are on the phone when there is no signal. */
const warm = () =>
  void Promise.allSettled([
    import("@/components/library/AddPanel"),
    import("@/components/library/Arrivals"),
    import("@/components/landing/PasteSheet"),
    import("@/lib/import"),
  ]);
const WARM_MS = 4000;

const TITLES: Partial<Record<Screen, string>> = { home: "Boss", library: "Library", listen: "Listen" };
/** After the first screen has settled: the other screens are drawn out of sight and sign-in loads. */
const SETTLE_MS = 900;

export function AppShell() {
  const { path, seq } = useRoute();
  const screen = screenOf(path) ?? "home";
  const [settled, setSettled] = useState(false);
  const wanted = useAuth((s) => s.wanted);

  useEffect(() => {
    rememberedName();
    // On "match my device", day turning to night while the app is open.
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const dusk = () => applySettings(useStore.getState().settings);
    mq.addEventListener("change", dusk);
    const t = setTimeout(() => {
      setSettled(true);
      loadAuth();
    }, SETTLE_MS);
    const w = setTimeout(warm, WARM_MS);
    return () => {
      mq.removeEventListener("change", dusk);
      clearTimeout(t);
      clearTimeout(w);
    };
  }, []);

  useEffect(() => {
    const title = TITLES[screen];
    if (title) document.title = title;
    if (screen === "read") return;
    const t = setTimeout(primeCurrent, WARM_MS / 2);
    return () => clearTimeout(t);
  }, [screen]);

  const shelf = (name: Screen, el: React.ReactNode) =>
    (settled || screen === name) && <Activity mode={screen === name ? "visible" : "hidden"}>{el}</Activity>;

  return (
    <>
      <Scroll path={path} seq={seq} />
      {shelf("home", <Landing />)}
      {shelf("library", <Library />)}
      {shelf("listen", <ListenShelf />)}
      {screen === "read" && <Reader key={seq} id={bookIdOf(path)} />}
      <OpenAnywhere />
      <AiKeyHost />
      <Offline />
      <NotSaved />
      {wanted && <ClerkLate />}
      <Asker />
    </>
  );
}

/** Puts each screen back where it was. First in the tree, so it runs before a book scrolls to its own place. */
function Scroll({ path, seq }: { path: string; seq: number }) {
  useLayoutEffect(() => {
    if (seq) window.scrollTo({ top: scrollFor(path), behavior: "instant" });
  }, [path, seq]);
  return null;
}
