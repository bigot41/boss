"use client";

import Link from "@/components/ui/AppLink";
import { Headphones, Library } from "lucide-react";
import { Account } from "@/components/account/Account";
import { Lockup } from "@/components/brand/Boss";
import { SettingsMenu } from "@/components/ui/SettingsMenu";

/**
 * The bar across the top of the home page and the library: the same pieces in
 * the same places on both, so moving between them never shifts anything.
 */
export function TopBar({ here, onLibrary }: { here?: "library" | "listen"; onLibrary?: () => void }) {
  return (
    <header data-topbar className="relative z-20 mx-auto flex h-[var(--topbar-h)] pt-[var(--sat)] w-full max-w-[1400px] shrink-0 items-center justify-between px-5 max-[380px]:px-4 sm:px-8">
      <Lockup onClick={onLibrary} />
      <nav aria-label="Main" className="flex items-center gap-1 max-[380px]:gap-0">
        <Link
          href="/library"
          aria-current={here === "library" ? "page" : undefined}
          onClick={(e) => {
            if (!onLibrary) return;
            e.preventDefault();
            onLibrary();
          }}
          className="mr-1 hidden h-9 items-center gap-2 rounded-full px-3 text-[14px] font-medium text-ink-2 transition-colors hover:bg-sunk hover:text-ink aria-[current=page]:bg-sunk aria-[current=page]:text-ink sm:inline-flex"
        >
          <Library size={17} />
          <span>Library</span>
        </Link>
        <Link
          href="/listen"
          aria-label="Listen"
          aria-current={here === "listen" ? "page" : undefined}
          className="mr-1 hidden h-9 items-center gap-2 rounded-full px-3 text-[14px] font-medium text-ink-2 transition-colors hover:bg-sunk hover:text-ink aria-[current=page]:bg-sunk aria-[current=page]:text-ink sm:inline-flex"
        >
          <Headphones size={17} />
          <span>Listen</span>
        </Link>
        <SettingsMenu compact />
        <Account />
      </nav>
    </header>
  );
}
