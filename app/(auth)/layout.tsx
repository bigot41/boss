import { ClerkProvider } from "@clerk/nextjs";
import { CLERK_APPEARANCE } from "@/lib/clerk-look";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <ClerkProvider appearance={CLERK_APPEARANCE}>{children}</ClerkProvider>;
}
