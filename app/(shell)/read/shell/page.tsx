import type { Metadata } from "next";

export const metadata: Metadata = { title: "Boss", robots: { index: false, follow: false } };

/** The page public/sw.js keeps and serves for every /read/<id>. */
export default function ReadShellPage() {
  return null;
}
