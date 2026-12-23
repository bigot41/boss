import { writeFileSync } from "node:fs";
import type { CapacitorConfig } from "@capacitor/cli";

// The address of your own Boss, from BOSS_URL in .env.local.
try {
  process.loadEnvFile(".env.local");
} catch {}
const site = new URL(process.env.BOSS_URL || "http://localhost:3100");
// The no-connection page inside the app needs it too.
writeFileSync("cap-www/address.js", `var BOSS = ${JSON.stringify(site.origin)};\n`);

/** Local add-on: the Android app. It opens the live site; native parts keep read-aloud playing with the screen off. */
const config: CapacitorConfig = {
  appId: "app.gloss.reader",
  appName: "Boss",
  webDir: "cap-www",
  server: {
    url: `${site.origin}/library`,
    androidScheme: "https",
    // Shown when the site can't be reached and no copy of it is on the phone yet.
    errorPath: "index.html",
    allowNavigation: [site.hostname, "*.clerk.accounts.dev", "*.clerk.com"],
  },
  android: { allowMixedContent: false },
  // The site draws under the status bar itself (viewport-fit=cover): say so at once, or the first page jumps.
  plugins: { SystemBars: { initialViewportFitValueHint: "cover" } },
};

export default config;
