/* Opens the app from the phone, with or without a signal.
 *
 * Each release is saved whole: the pages and the exact scripts, styles and fonts they name, in one cache.
 * A launch is answered from the saved release at once. A newer one is fetched behind it and takes over only
 * after every one of its files has arrived: at once on a screen nobody has touched (lib/release.ts), otherwise
 * at the next launch.
 *
 * Off switch: the browser re-reads this file on every launch, past its caches. Deploy a sw.js that deletes
 * the caches and calls self.registration.unregister() and every phone goes back to the network.
 */
const READER = "/read/shell";
const PAGES = ["/", "/library", "/listen", READER];
const META = "gloss-meta";
/** Pictures and the sign-in scripts: not part of a release. */
const FILES = "gloss-files";
const CHECK_EVERY = 60_000;

/** { name, prev, at }: the release in use, the one before it (a page may still be open on it), and when it was saved. */
let now = null;
async function current() {
  if (now) return now;
  const hit = await (await caches.open(META)).match("/current");
  return (now = hit ? await hit.json() : null);
}

async function fetchPage(path) {
  const res = await fetch(path, { cache: "no-cache" });
  if (!res.ok || res.redirected) throw new Error(`${path}: ${res.status}`);
  return res;
}

/** Saves the release that is live now. Throws, changing nothing, unless every file of it arrives. */
async function saveRelease() {
  const cur = await current();
  const name = `gloss-app-${Date.now()}`;
  const c = await caches.open(name);
  try {
    const files = new Set();
    await Promise.all(
      PAGES.map(async (p) => {
        const res = await fetchPage(p);
        const html = await res.clone().text();
        for (const f of html.match(/\/(?:_next\/static|fonts)\/[^"'\s)<>\\]+/g) || []) files.add(f);
        await c.put(p, res);
      }),
    );
    // Files that did not change between releases are copied, not downloaded again.
    await Promise.all(
      [...files].map(async (f) => {
        const had = await caches.match(f);
        if (had) await c.put(f, had);
        else await c.add(f);
      }),
    );
  } catch (err) {
    await caches.delete(name);
    throw err;
  }
  const next = { name, prev: cur ? cur.name : null, at: Date.now() };
  await (await caches.open(META)).put("/current", new Response(JSON.stringify(next)));
  now = next;
  const keep = new Set([META, FILES, next.name, next.prev]);
  // Only once there was a release of this kind before: a page opened by the old service worker still uses its caches.
  if (cur) for (const k of await caches.keys()) if (k.startsWith("gloss-") && !keep.has(k)) await caches.delete(k);
  if (cur) for (const w of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) w.postMessage({ newer: true });
}

let checking = null;
let checkedAt = 0;
/** Is there a newer release? The reader page is the smallest, and it names its build. */
function check() {
  if (checking || Date.now() - checkedAt < CHECK_EVERY) return checking || Promise.resolve();
  checkedAt = Date.now();
  checking = (async () => {
    const cur = await current();
    const saved = cur && (await (await caches.open(cur.name)).match(READER));
    if (saved && (await saved.text()) === (await (await fetchPage(READER)).text())) return;
    await saveRelease();
  })()
    .catch(() => {})
    .finally(() => (checking = null));
  return checking;
}

self.addEventListener("install", (e) => {
  e.waitUntil(saveRelease().then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

async function page(e, url) {
  const path = url.pathname.startsWith("/read/") ? READER : url.pathname;
  const cur = await current();
  const hit = cur && PAGES.includes(path) && (await (await caches.open(cur.name)).match(path));
  if (hit) {
    e.waitUntil(check());
    return hit;
  }
  try {
    return await fetch(e.request);
  } catch (err) {
    if (cur && !PAGES.includes(path)) return Response.redirect(`${self.location.origin}/`, 302);
    throw err;
  }
}

/** Files with their version in the name: whichever release they came with, they never change. */
async function fixed(e) {
  const req = e.request;
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    const cur = await current();
    await (await caches.open(cur ? cur.name : FILES)).put(req, res.clone());
  } else if (res.status === 404) e.waitUntil(outdated(e.clientId));
  return res;
}

/** The page asked for a part that a newer release has replaced: save that release, then have the page start again on it. */
async function outdated(clientId) {
  checkedAt = 0;
  const was = (await current())?.name;
  await check();
  if ((await current())?.name === was) return;
  (await self.clients.get(clientId))?.postMessage({ outdated: true });
}

/** Shown at once from the phone, refreshed for next time. */
async function savedFirst(e) {
  const c = await caches.open(FILES);
  const hit = await c.match(e.request);
  const fresh = fetch(e.request).then(async (res) => {
    if (res.ok || res.type === "opaque") await c.put(e.request, res.clone());
    return res;
  });
  if (!hit) return fresh;
  e.waitUntil(fresh.catch(() => {}));
  return hit;
}

/** Parts of the app that load when first used, reported by the running page so they are here next time. */
async function keepAssets(urls) {
  const cur = await current();
  const c = await caches.open(cur ? cur.name : FILES);
  for (const raw of new Set(urls)) {
    const u = new URL(raw, self.location.origin);
    if (u.origin !== self.location.origin || !u.pathname.startsWith("/_next/static/")) continue;
    if (!(await caches.match(u.href))) await c.add(u.href).catch(() => {});
  }
}

self.addEventListener("message", (e) => {
  if (e.data?.check) e.waitUntil(check());
  if (Array.isArray(e.data?.keepAssets)) e.waitUntil(keepAssets(e.data.keepAssets));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) {
    if (/clerk/.test(url.hostname) && /\.js$/.test(url.pathname)) e.respondWith(savedFirst(e));
    return;
  }
  if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;
  if (/^\/(_next\/static|fonts)\//.test(url.pathname) || /\.wasm$/.test(url.pathname)) return e.respondWith(fixed(e));
  if (req.headers.get("RSC") === "1" || url.searchParams.has("_rsc")) return;
  if (req.mode === "navigate") {
    // The one-time code in this address must not be kept.
    if (url.pathname === "/connect") return;
    // Coming back from a sign-in: the server has to see it.
    if ([...url.searchParams.keys()].some((k) => k.startsWith("__clerk"))) return;
    return e.respondWith(page(e, url));
  }
  if (/\.(png|jpg|jpeg|webp|svg|ico)$/.test(url.pathname)) e.respondWith(savedFirst(e));
});
