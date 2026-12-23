"use client";

import { barBtn } from "@/components/ui/Popover";
import { useAuth } from "@/lib/auth";
import { SignInButton } from "./SignIn";
import { slotRef } from "./slots";

/** Signed out: a quiet "Sign in". Signed in: the account picture, with its menu. */
export function Account() {
  const status = useAuth((s) => s.status);
  if (status === "out")
    return (
      <SignInButton>
        <button type="button" className={`${barBtn} !px-3 whitespace-nowrap`} data-tip="Keep your highlights and notes on every device">
          Sign in
        </button>
      </SignInButton>
    );
  // Its room is kept while sign-in loads, so the bar never shifts.
  return <span ref={slotRef} className="grid size-9 shrink-0 place-items-center [@media(pointer:coarse)]:size-11" />;
}
