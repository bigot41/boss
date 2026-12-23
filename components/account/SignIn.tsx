"use client";

import { cloneElement, type ReactElement, type ReactNode } from "react";
import { signIn, useAuth } from "@/lib/auth";

/** Opens the sign-in window from the button inside it, loading the sign-in code first if it has to. */
export function SignInButton({ children }: { children: ReactElement<{ onClick?: (e: React.MouseEvent) => void }> }) {
  return cloneElement(children, {
    onClick: (e: React.MouseEvent) => {
      children.props.onClick?.(e);
      signIn();
    },
  });
}

/** Shown only when we know nobody is signed in. */
export function SignedOut({ children }: { children: ReactNode }) {
  return useAuth((s) => s.status) === "out" ? children : null;
}
