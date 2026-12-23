"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

let openPopoverCount = 0;
function syncPopoverFlag() {
  if (typeof document === "undefined") return;
  if (openPopoverCount > 0) document.documentElement.dataset.popoverOpen = "";
  else delete document.documentElement.dataset.popoverOpen;
  window.dispatchEvent(new CustomEvent("gloss:popover", { detail: openPopoverCount > 0 }));
}

/** A button that opens a small panel. Closes on outside click and Escape. */
export function Popover({
  label,
  trigger,
  children,
  align = "right",
  width = 300,
  triggerClass = "",
  tip,
  openOn,
}: {
  label: string;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "left" | "right";
  width?: number;
  triggerClass?: string;
  /** The trigger's tooltip; defaults to the label. */
  tip?: string;
  /** A window event that opens the panel from elsewhere on the page. */
  openOn?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // Local add-on: on a narrow (phone) screen, slide the panel so it stays on screen and size maxHeight to available space.
  const [nudge, setNudge] = useState(0);
  const [maxH, setMaxH] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open) {
      setNudge(0);
      setMaxH(undefined);
      return;
    }
    const update = () => {
      if (!panel.current || !ref.current) return;
      // Measured from the layout, not the panel box, which is mid-animation (scaled) right now.
      const box = ref.current.getBoundingClientRect();
      const w = panel.current.offsetWidth;
      const left = align === "right" ? box.right - w : box.left;
      const m = 8;
      setNudge(left < m ? m - left : left + w > window.innerWidth - m ? window.innerWidth - m - (left + w) : 0);
      const top = Math.max(0, box.bottom + 8);
      const vh = window.visualViewport?.height ?? window.innerHeight;
      setMaxH(Math.max(180, Math.floor(vh - top - 16)));
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    window.visualViewport?.addEventListener("resize", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
      window.visualViewport?.removeEventListener("resize", update);
    };
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    openPopoverCount++;
    syncPopoverFlag();
    return () => {
      openPopoverCount = Math.max(0, openPopoverCount - 1);
      syncPopoverFlag();
    };
  }, [open]);

  useEffect(() => {
    if (!openOn) return;
    // On the next frame, so the click that sent the event does not count as an outside click.
    const show = () => requestAnimationFrame(() => setOpen(true));
    window.addEventListener(openOn, show);
    return () => window.removeEventListener(openOn, show);
  }, [openOn]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      // During a view transition the pointer lands on the root's snapshot, not on the page.
      if (e.target === document.documentElement && document.documentElement.classList.contains("theme-swap")) return;
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={label}
        data-tip={open ? undefined : tip ?? label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        className={`${triggerClass} ${open ? "bg-sunk text-ink" : ""}`}
      >
        {trigger}
      </button>
      {open && (
        <div
          ref={panel}
          role="dialog"
          aria-label={label}
          className={`pop scroll-thin absolute top-[calc(100%+8px)] z-[60] overflow-y-auto overscroll-contain p-4 ${align === "right" ? "right-0" : "left-0"}`}
          style={{
            // Phones: one even 12 px margin each side instead of a narrow panel hugging one edge.
            width: typeof window !== "undefined" && window.innerWidth < 640 ? "calc(100vw - 24px)" : `min(${width}px, calc(100vw - 16px))`,
            maxHeight: maxH ? `${maxH}px` : "calc(100dvh - var(--topbar-h) - env(safe-area-inset-bottom, 0px) - 20px)",
            paddingBottom: "max(16px, env(safe-area-inset-bottom, 0px))",
            translate: `${nudge}px 0`,
            ["--origin" as string]: align === "right" ? "top right" : "top left",
          }}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** Every nav control: same height, same center line, same hover; >=44px on touch. */
export const barBtn =
  "inline-flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-full px-2.5 text-[13.5px] font-medium leading-none text-ink-2 transition-[background-color,color,transform] duration-150 hover:bg-sunk hover:text-ink active:scale-[0.94] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11";
