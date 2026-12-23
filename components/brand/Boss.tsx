import Link from "@/components/ui/AppLink";

/** A heavy B whose two counters are the pages of an open book. The same shape is app/icon.svg. */
export function BossMark({ className = "size-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      <path fillRule="evenodd" d={BOSS_PATH} />
    </svg>
  );
}

export const BOSS_PATH =
  "M2.5 2H14.6C18.6 2 21 4.1 21 7.3C21 9.4 20 10.9 18.3 11.7C20.7 12.4 22 14.2 22 16.6C22 20 19.4 22 15.1 22H2.5ZM7.6 6.1V10.7L15.6 9.3V4.9ZM7.6 13.5V18.1L16.4 19.4V14.9Z";

export function BossWordmark() {
  return (
    <span className="flex h-9 items-center gap-2 text-ink">
      <BossMark className="size-[24px] shrink-0 text-[var(--rubric)]" />
      <span className="shout text-[20px] !leading-none">Boss</span>
    </span>
  );
}

export function Lockup({ href = "/library", onClick }: { href?: string; onClick?: () => void }) {
  return (
    <Link
      href={href}
      aria-label="Boss, back to your library"
      className="rounded-md"
      onClick={(e) => {
        if (!onClick) return;
        e.preventDefault();
        onClick();
      }}
    >
      <BossWordmark />
    </Link>
  );
}
