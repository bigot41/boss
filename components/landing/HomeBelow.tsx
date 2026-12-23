"use client";

import Link from "@/components/ui/AppLink";
import { useMemo } from "react";
import { ArrowRight } from "lucide-react";
import { SignInButton } from "@/components/account/SignIn";
import { tidyTitle } from "@/lib/article";
import { useStore } from "@/lib/store";
import { todaysReview } from "@/lib/review";
import { DailyHighlight } from "./DailyHighlight";
import { Desk, DeskLink } from "./Desk";

const RECENT = 3;

const STEPS = [
  { title: "Add something", body: "A link, a PDF or an EPUB book." },
  { title: "Select a line", body: "Or a single word, or a whole passage." },
  { title: "Ask Boss", body: "The answer sits beside the line and shows where it came from." },
];

function SignInLine({ children }: { children: string }) {
  return (
    <>
      {children}{" "}
      <SignInButton>
        <button type="button" className="font-medium text-ink-2 underline decoration-rule-strong underline-offset-4 transition-colors hover:text-ink [@media(pointer:coarse)]:-my-2.5 [@media(pointer:coarse)]:inline-block [@media(pointer:coarse)]:py-2.5">
          Sign in
        </button>
      </SignInButton>
    </>
  );
}

/**
 * What lies on the desk. With highlights, they are yours: today's review while
 * one is due, otherwise the lines you marked last. Before that, how it works.
 */
export function HomeBelow({ signedIn }: { signedIn: boolean }) {
  const hydrated = useStore((s) => s.notesReady);
  const highlights = useStore((s) => s.highlights);
  const library = useStore((s) => s.library);
  const setUI = useStore((s) => s.setUI);

  const titleOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const x of library) m.set(x.id, x.title);
    return m;
  }, [library]);

  const all = useMemo(
    () =>
      Object.values(highlights)
        .flat()
        .filter((h) => titleOf.has(h.articleId))
        .sort((a, b) => b.createdAt - a.createdAt),
    [highlights, titleOf]
  );

  // Held open at its full size until the shelf is read, so nothing shifts when it fills.
  // On phones the tiles stack vertically, so keep an invisible copy of the three steps to match that height.
  if (!hydrated)
    return (
      <div className="desk is-holding max-sm:!h-auto" aria-hidden>
        <div className="invisible pointer-events-none select-none sm:hidden">
          <div className="desk-head" />
          <ol className="desk-tiles">
            {STEPS.map((s, i) => (
              <li key={s.title} className="desk-tile is-step">
                <span className="desk-step-n">{i + 1}</span>
                <p className="mt-3 text-[14.5px] font-medium">{s.title}</p>
                <p className="mt-1 text-[13.5px] leading-[1.42]">{s.body}</p>
              </li>
            ))}
          </ol>
          <p className="desk-foot">&nbsp;</p>
        </div>
      </div>
    );

  const foot = signedIn ? null : <SignInLine>{all.length ? "Your highlights are on this device only." : "Read on more than one device?"}</SignInLine>;

  // Before any highlights: three steps, for first-timers and anyone signed out.
  if (!all.length)
    return (
      <Desk label="How it works" foot={foot}>
        <ol className="desk-tiles">
          {STEPS.map((s, i) => (
            <li key={s.title} className="desk-tile is-step" style={{ ["--i" as string]: i }}>
              <span className="desk-step-n">{i + 1}</span>
              <p className="mt-3 text-[14.5px] font-medium text-ink">{s.title}</p>
              <p className="mt-1 text-[13.5px] leading-[1.42] text-ink-3">{s.body}</p>
            </li>
          ))}
        </ol>
      </Desk>
    );

  if (todaysReview(all).deck.length > 0) return <DailyHighlight foot={foot} />;

  return (
    <Desk
      label="Your latest highlights"
      aside={
        <DeskLink onClick={() => setUI({ shelf: "highlights" })}>
          <span className="[@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:items-center">{`All ${all.length}`}</span>
        </DeskLink>
      }
      foot={foot}
    >
      <ol className="desk-tiles">
        {all.slice(0, RECENT).map((h, i) => (
          <li key={h.id} style={{ ["--i" as string]: i }}>
            <Link href={`/read/${h.articleId}?hl=${h.id}`} className="desk-tile is-quote">
              <p className="line-clamp-3 font-serif text-[15.5px] leading-[1.5] text-ink">
                <span className="m-hl" data-c={h.color && h.color !== "yellow" ? h.color : undefined}>
                  {h.anchor.quote.trim()}
                </span>
              </p>
              <p className="desk-source">
                <span className="truncate">{tidyTitle(titleOf.get(h.articleId)!)}</span>
                <ArrowRight size={13} className="desk-source-go" aria-hidden />
              </p>
            </Link>
          </li>
        ))}
        {/* Fewer than three: the room left keeps the row's shape. */}
        {all.length < RECENT && (
          <li className="desk-tile is-room" style={{ ["--i" as string]: all.length, gridColumn: `span ${RECENT - all.length}` }}>
            Select a line in anything you read, and it waits for you here.
          </li>
        )}
      </ol>
    </Desk>
  );
}
