import { AppShell } from "@/components/shell/AppShell";

/** Home, Library, Listen and the reader are one page: AppShell draws them, the routes below only name them. */
export default function ShellLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <AppShell />
      {children}
    </>
  );
}
