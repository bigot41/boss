"use client";

import Link from "@/components/ui/AppLink";
import { Headphones, Home, Library } from "lucide-react";

/**
 * Thumb-reachable bottom navigation for phones (Home / Library / Listen).
 * Rendered only on the shelf/home/listen routes — never inside the reader,
 * so it can never clash with the ListenBar or composer.
 */
export function MobileTabBar({ here }: { here: "home" | "library" | "listen" }) {
  const tabs: { key: "home" | "library" | "listen"; href: string; label: string; icon: typeof Home }[] = [
    { key: "home", href: "/", label: "Home", icon: Home },
    { key: "library", href: "/library", label: "Library", icon: Library },
    { key: "listen", href: "/listen", label: "Listen", icon: Headphones },
  ];

  return (
    <nav aria-label="Primary" className="mobile-tab-bar">
      {tabs.map(({ key, href, label, icon: Icon }) => (
        <Link key={key} href={href} aria-current={here === key ? "page" : undefined} className="mobile-tab">
          <Icon size={20} strokeWidth={here === key ? 2.1 : 1.75} aria-hidden />
          <span>{label}</span>
        </Link>
      ))}
    </nav>
  );
}
