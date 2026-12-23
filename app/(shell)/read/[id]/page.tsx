import type { Metadata } from "next";

export const metadata: Metadata = { title: "Boss", robots: { index: false, follow: false } };

/** A book's text lives on the device (or in the reader's account), so the server has nothing to draw here. */
export default function ReadPage() {
  return null;
}
