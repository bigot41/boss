"use client";

import type { AnchorHTMLAttributes } from "react";
import { bookIdOf, navigate, screenOf } from "@/lib/route";
import { primeDoc } from "@/lib/store";

/** A link between the app's own screens: a real link to open or copy, an instant switch when tapped. */
export default function AppLink({ href, onClick, onPointerDown, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return (
    <a
      href={href}
      onPointerDown={(e) => {
        onPointerDown?.(e);
        // The book starts loading as the finger lands, not when it lifts.
        const id = bookIdOf(href.split(/[?#]/)[0]);
        if (id) primeDoc(id);
      }}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        if (!screenOf(href.split(/[?#]/)[0])) return;
        e.preventDefault();
        navigate(href);
      }}
      {...rest}
    />
  );
}
