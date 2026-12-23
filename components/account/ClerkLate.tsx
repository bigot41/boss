"use client";

import { ClerkProvider, UserButton, useAuth as useClerkAuth, useClerk, useUser } from "@clerk/nextjs";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { settleAuth, useAuth } from "@/lib/auth";
import { CLERK_APPEARANCE } from "@/lib/clerk-look";
import { useStore } from "@/lib/store";
import { startSync } from "@/lib/sync";
import { useAccountSlots } from "./slots";

/** Everything that needs Clerk, in one piece the app loads after the first screen is up. */
export default function ClerkLate() {
  return (
    <ClerkProvider appearance={CLERK_APPEARANCE}>
      <Bridge />
    </ClerkProvider>
  );
}

function Bridge() {
  const { isLoaded, userId } = useClerkAuth();
  const { user, isLoaded: userLoaded } = useUser();
  const clerk = useClerk();
  const asked = useAuth((s) => s.asked);
  const slots = useAccountSlots((s) => s.slots);

  useEffect(() => {
    if (isLoaded && userLoaded) settleAuth({ userId: userId ?? null, first: user?.firstName ?? null, full: user?.fullName ?? null });
  }, [isLoaded, userLoaded, userId, user]);

  // Signed in: keep this device and the account in step.
  useEffect(() => {
    if (!isLoaded || !userId) return;
    useStore.getState().hydrate();
    const s = startSync(userId);
    return () => s.stop();
  }, [isLoaded, userId]);

  useEffect(() => {
    if (!asked || !isLoaded) return;
    useAuth.setState({ asked: false });
    if (!userId) clerk.openSignIn();
  }, [asked, isLoaded, userId, clerk]);

  if (!userId) return null;
  return [...slots].map((el, i) => createPortal(<UserButton appearance={{ elements: { avatarBox: "size-7" } }} />, el, String(i)));
}
