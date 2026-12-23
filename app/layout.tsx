import type { Metadata, Viewport } from "next";
import { Atkinson_Hyperlegible_Next, Literata } from "next/font/google";
import { BOOT_SCRIPT } from "@/lib/settings";
import "./fonts.css";
import "./globals.css";
import { Tooltips } from "@/components/ui/Tooltips";
import { OG_IMAGE, SITE_URL } from "@/lib/brand";

// Optional reading faces: declared here, fetched only when a reader picks them.
const book = Literata({
  subsets: ["latin", "latin-ext"],
  axes: ["opsz"],
  style: ["normal", "italic"],
  variable: "--nf-book",
  display: "swap",
  preload: false,
});

const legible = Atkinson_Hyperlegible_Next({
  subsets: ["latin", "latin-ext"],
  style: ["normal", "italic"],
  variable: "--nf-legible",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
});

const DESCRIPTION = "Read and listen to your books, and ask about any line. The answer sits beside the words and cites the paragraphs it used.";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  metadataBase: new URL(SITE_URL),
  title: { default: "Boss", template: "%s" },
  description: DESCRIPTION,
  applicationName: "Boss",
  openGraph: { type: "website", siteName: "Boss", title: "Boss", description: DESCRIPTION, url: "/", images: [OG_IMAGE] },
  twitter: { card: "summary_large_image", title: "Boss", description: DESCRIPTION, images: [OG_IMAGE.url] },
};

export const viewport: Viewport = {
  viewportFit: "cover",
  // No themeColor here: Next would add a second, static tag. The one theme-color tag is made and kept
  // current by BOOT_SCRIPT and applySettings (lib/settings.ts), from the chosen theme's --bg.
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${book.variable} ${legible.variable}`} suppressHydrationWarning>
      <head>
        <link rel="preload" href="/fonts/archivo-1.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="preload" href="/fonts/newsreader-1.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <script dangerouslySetInnerHTML={{ __html: BOOT_SCRIPT }} />
      </head>
      <body>
        {children}
        <Tooltips />
      </body>
    </html>
  );
}
