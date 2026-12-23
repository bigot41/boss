"""
Blank-page check for long books on a phone screen (Playwright, Pixel 7).

  npm run dev            # localhost:3100, dev build (the probe hook is dev-only)
  python scripts/reader-blank-check.py [article.json] [scenario,scenario...]

Opens a 16,000-paragraph book (made up, or the Article JSON given) deep in, then for each scenario
checks the screen never stays over empty spacer: resume card, Keep reading, flings, a reading
position arriving from another device, freeze/resume, resizes, the text read again with one block
more or less, a font change, listening behind a locked screen, a window forced off screen, and the
"didn't load" card when the window can't be fixed. Exit code 1 if any check stays blank.

Every check also holds the page under PAGE_LIMIT px: Android's WebView draws nothing past 2^23 device
pixels (2,796,202 CSS px on a 3x phone), and desktop Chrome draws on, so height is what a test here can see.
  python scripts/reader-blank-check.py his-book.json @b13596 cold-open-card   # open on that paragraph
"""
import json, pathlib, sys
from playwright.sync_api import sync_playwright

BASE = "http://localhost:3100"
OUT = pathlib.Path(__file__).parent / "out" / "reader-blank"
OUT.mkdir(parents=True, exist_ok=True)


def synthetic(n=16450):
    words = "the count said that he would come again tomorrow evening with the letter from Marseilles and nothing more".split()
    blocks = []
    for i in range(1, n + 1):
        if i % 35 == 1:
            blocks.append({"id": f"b{i}", "type": "h2", "runs": [{"text": f"Chapter {i // 35 + 1}"}]})
        else:
            k = 12 + (i * 37) % 140
            text = " ".join(words[(i + j) % len(words)] for j in range(k)).capitalize() + "."
            blocks.append({"id": f"b{i}", "type": "p", "runs": [{"text": text}]})
    return {"id": "blank-check-book", "title": "Blank check", "blocks": blocks, "origin": "file", "addedAt": 0}


args = [a for a in sys.argv[1:]]
AT = next((a[1:] for a in args if a.startswith("@")), None)
args = [a for a in args if not a.startswith("@")]
PAGE_LIMIT = 1_100_000
doc = json.loads(pathlib.Path(args.pop(0)).read_text(encoding="utf8")) if args and args[0].endswith(".json") else synthetic()
ONLY = args[0].split(",") if args else None
AID = doc["id"]
BLOCKS = doc["blocks"]
TARGET = next(i for i, b in enumerate(BLOCKS) if b["id"] == AT) if AT else int(len(BLOCKS) * 0.827)
TID = BLOCKS[TARGET]["id"]
DOC = json.dumps(doc)

PROBE = """() => {
  const vh = innerHeight;
  const all = Array.from(document.querySelectorAll('.prose-read [data-block]'));
  const vis = all.filter(e => { const r = e.getBoundingClientRect(); return r.bottom > 60 && r.top < vh - 60; });
  const art = document.querySelector('.prose-read');
  const ar = art ? art.getBoundingClientRect() : null;
  const inArticle = ar ? (ar.top < vh * 0.5 && ar.bottom > vh * 0.5) : false;
  const R = window.__glossReader;
  return { y: Math.round(scrollY), h: document.documentElement.scrollHeight, visible: vis.length, inArticle, blank: inArticle && vis.length === 0,
    ids: vis.map(e => e.dataset.block), resume: !!document.querySelector('[data-resume]'),
    win: R ? R.win() : null, stuck: !!document.querySelector('[data-reader-stuck]'), errs: (window.__errs || []).slice(-3) };
}"""
HIDE = """(hidden) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => hidden ? 'hidden' : 'visible' });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden }); document.dispatchEvent(new Event('visibilitychange')); }"""
RAF = """() => { if (window.__rafQ) return; window.__rafQ = []; window.__rafPaused = false; const o = requestAnimationFrame.bind(window), oc = cancelAnimationFrame.bind(window);
  let id = 1e6; window.requestAnimationFrame = (cb) => { if (!window.__rafPaused) return o(cb); const k = ++id; window.__rafQ.push([k, cb]); return k; };
  window.cancelAnimationFrame = (k) => { window.__rafQ = window.__rafQ.filter(([x]) => x !== k); oc(k); };
  window.__flushRaf = () => { window.__rafPaused = false; const q = window.__rafQ; window.__rafQ = []; for (const [, cb] of q) o(cb); }; }"""
failures = []


def watch(pg, name, waits=(0, 150, 600, 2500), want_ok_at_end=True):
    last = None
    for t in waits:
        if t:
            pg.wait_for_timeout(t)
        last = pg.evaluate(PROBE)
        tall = last["h"] > PAGE_LIMIT
        print(f"  {name:<22} +{t:>4}ms {'BLANK' if last['blank'] else 'ok   '} y={last['y']} h={last['h']}{' TOO-TALL' if tall else ''} win={last['win']} vis={last['visible']} {'STUCK-CARD ' if last['stuck'] else ''}{last['errs'] or ''}")
        if tall and name not in failures:
            failures.append(name + " (page too tall for Android)")
    if want_ok_at_end and (last["blank"] or last["errs"]):
        failures.append(name)
    pg.screenshot(path=str(OUT / f"{name}.png"))
    return last


def fresh(p):
    b = p.chromium.launch()
    ctx = b.new_context(**p.devices["Pixel 7"])
    pg = ctx.new_page()
    pg.add_init_script("window.__errs=[];addEventListener('error',e=>__errs.push(String(e.message)));addEventListener('unhandledrejection',e=>__errs.push(String(e.reason)));")
    pg.goto(BASE + "/library", wait_until="domcontentloaded")
    pg.wait_for_timeout(1000)
    pg.evaluate("""async ([doc, id, block]) => {
      const a = JSON.parse(doc);
      const db = await new Promise((res, rej) => { const r = indexedDB.open('gloss', 3); r.onupgradeneeded = () => { for (const n of ['docs','files','format_cache']) if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      await new Promise((res) => { const t = db.transaction('docs', 'readwrite'); t.objectStore('docs').put(a, id); t.oncomplete = res; });
      const pr = JSON.parse(localStorage.getItem('gloss:progress') || '{}'); pr[id] = { block, off: 3, pct: 0.827, at: Date.now() - 60000 }; localStorage.setItem('gloss:progress', JSON.stringify(pr));
      localStorage.setItem('gloss:settings', JSON.stringify({ theme: 'night' }));
    }""", [DOC, AID, TID])
    pg.goto(BASE + "/read/" + AID, wait_until="domcontentloaded")
    pg.wait_for_selector(".prose-read [data-block]", timeout=120000)
    pg.wait_for_function("() => window.__glossReader", timeout=30000)
    pg.wait_for_timeout(1500)
    return b, ctx, pg


def remote(pg, block):
    pg.evaluate("""([id, block]) => { const S = window.__glossReader.store; const s = S.getState(); const at = Date.now();
      S.setState({ progress: { ...s.progress, [id]: { block, pct: 0.8, at } }, remoteProgressAt: { ...s.remoteProgressAt, [id]: at } }); }""", [AID, block])


def replaced(pg, delta):
    pg.evaluate("""([doc, delta, at]) => { const a = JSON.parse(doc); const blocks = a.blocks.slice();
      if (delta > 0) blocks.splice(at, 0, ...Array.from({ length: delta }, (_, k) => ({ id: 'u-x' + k, type: 'p', runs: [{ text: 'Inserted paragraph.' }] })));
      else if (delta < 0) blocks.splice(at, 1);
      window.dispatchEvent(new CustomEvent('gloss:text-replaced', { detail: { ...a, blocks } })); }""", [DOC, delta, TARGET - 2000])


def fling(pg, dy):
    pg.evaluate("""(dy) => new Promise(res => { let v = dy * 0.12, n = 0; const f = () => { scrollBy(0, v); v *= 0.88; if (++n < 30) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); })""", dy)


def keep_reading(pg):
    kr = pg.get_by_role("button", name="Keep reading")
    if kr.count():
        kr.first.click()


def flings(pg):
    keep_reading(pg)
    for dy in [-2500] * 4 + [4000] * 5 + [-9000, 15000]:
        fling(pg, dy)
        pg.wait_for_timeout(350)
        r = pg.evaluate(PROBE)
        if r["blank"]:
            print("   blank after fling", dy, r)


def locked_listen(pg):
    """The voice walks on for ~400 paragraphs while the page is hidden (no frames), then the screen comes on."""
    pg.evaluate(RAF)
    keep_reading(pg)
    pg.wait_for_timeout(300)
    pg.evaluate("() => { window.__rafPaused = true; }")
    pg.evaluate(HIDE, True)
    for k in range(0, 420, 3):
        pg.evaluate("(b) => window.__glossReader.listen.setState({ status: 'playing', block: b })", BLOCKS[TARGET + k]["id"])
        pg.wait_for_timeout(10)
    pg.wait_for_timeout(300)
    pg.evaluate(HIDE, False)
    r = pg.evaluate(PROBE)
    print("  screen on, before any frame:", "BLANK" if r["blank"] else "ok", r["win"])
    if r["blank"]:
        failures.append("locked-listen (first frame on unlock)")
    pg.evaluate("() => window.__flushRaf()")


def forced(pg):
    """The window put far from the screen once: the page must put it back by itself."""
    pg.evaluate("(t) => window.__glossReader.force(t - 3000, t - 2900)", TARGET)


def stuck(pg):
    """The window can't be fixed (forced off screen again and again): the reader is told, and Show it again works."""
    # An empty window (nothing mounted), put back every 30ms whatever the page does to fix it.
    pg.evaluate("(t) => { window.__forceT = setInterval(() => window.__glossReader.force(t, t), 30); }", TARGET)
    pg.wait_for_timeout(3500)
    r = pg.evaluate(PROBE)
    print("  card shown while stuck:", r["stuck"])
    if not r["stuck"]:
        failures.append("stuck (no card)")
    pg.screenshot(path=str(OUT / "stuck-card-shown.png"))
    pg.evaluate("() => clearInterval(window.__forceT)")
    pg.get_by_role("button", name="Show it again").click()


def cold_open_card(pg):
    """Cold open on the saved paragraph with the resume card up, nothing tapped (the 2026-12-16 Galaxy report)."""
    r = pg.evaluate(PROBE)
    ok = r["resume"] and TID in r["ids"] and not r["blank"]
    print("  card up:", r["resume"], " saved paragraph on screen:", TID in r["ids"], " page height:", r["h"])
    if not ok:
        failures.append("cold-open-card (saved paragraph not on screen with the card)")


def start_over(pg):
    """Start over from deep in: the top of the text, its first paragraph on screen."""
    pg.get_by_role("button", name="Start over").click()
    pg.wait_for_timeout(800)
    r = pg.evaluate(PROBE)
    print("  after Start over: y", r["y"], "first on screen", r["ids"][:1])
    if r["y"] > 1000 or BLOCKS[0]["id"] not in r["ids"][:8]:
        failures.append("start-over (not at the start)")


def read_up(pg):
    """Scroll back up through ~500,000 px in steps, past the point where the page re-bases what it leaves out above."""
    keep_reading(pg)
    seen = []
    for k in range(110):
        pg.evaluate("() => scrollBy(0, -4500)")
        pg.wait_for_timeout(120 if k % 10 else 500)
        r = pg.evaluate(PROBE)
        if r["blank"] or not r["ids"]:
            print("   blank while reading up, step", k, r)
            failures.append("read-up (blank)")
            break
        seen.append(pg.evaluate("(ids) => window.__glossReader.order.get(ids[0])", r["ids"]))
    # Scrolling up must only ever move back through the text (a bad re-base jumps forward or far back).
    jumps = [b - a for a, b in zip(seen, seen[1:]) if b > a or a - b > 200]
    print("  read up from", seen[:1], "to", seen[-1:], "odd moves:", jumps[:5])
    if jumps:
        failures.append("read-up (position jumped)")


def to_page_end(pg):
    """Fling to the very bottom of the page, again and again, to the end of the book: each lands in the bottom spacer far
    from the paragraphs (the page re-bases on the way, near the end too, where it gets shortest)."""
    keep_reading(pg)
    seen = []
    for k in range(40):
        pg.evaluate("() => scrollTo(0, document.documentElement.scrollHeight - innerHeight)")
        pg.wait_for_timeout(900)
        r = pg.evaluate(PROBE)
        if r["blank"] or not r["ids"]:
            print("   blank at the page end, step", k, r)
            failures.append("page-end (blank)")
            break
        seen.append(pg.evaluate("(ids) => window.__glossReader.order.get(ids[0])", r["ids"]))
        if seen[-1] >= len(BLOCKS) - 30:
            break
    back = [b - a for a, b in zip(seen, seen[1:]) if b < a]
    print("  page end steps:", seen[:3], "...", seen[-2:], "moved back:", back[:5])
    if back or seen[-1] < len(BLOCKS) - 30:
        failures.append("page-end (did not move steadily to the end)")


SCENARIOS = {
    "page-end": lambda pg, cdp: to_page_end(pg),
    "cold-open-card": lambda pg, cdp: cold_open_card(pg),
    "start-over": lambda pg, cdp: start_over(pg),
    "read-up": lambda pg, cdp: read_up(pg),
    "open": lambda pg, cdp: None,
    "keep-reading": lambda pg, cdp: keep_reading(pg),
    "flings": lambda pg, cdp: flings(pg),
    "remote-near": lambda pg, cdp: remote(pg, BLOCKS[TARGET + 30]["id"]),
    "remote-far": lambda pg, cdp: remote(pg, BLOCKS[TARGET - 3000]["id"]),
    "remote-twice": lambda pg, cdp: (remote(pg, BLOCKS[TARGET - 3000]["id"]), pg.wait_for_timeout(60), remote(pg, BLOCKS[TARGET + 90]["id"])),
    "freeze": lambda pg, cdp: (cdp.send("Page.setWebLifecycleState", {"state": "frozen"}), pg.wait_for_timeout(1500), cdp.send("Page.setWebLifecycleState", {"state": "active"})),
    "resize": lambda pg, cdp: [(pg.set_viewport_size({"width": 412, "height": h}), pg.wait_for_timeout(40)) for h in (859, 915, 600, 915, 400, 915)],
    "replace+1": lambda pg, cdp: replaced(pg, 1),
    "replace-1": lambda pg, cdp: replaced(pg, -1),
    # A page read again adds 300 paragraphs above the reader: they stay on their paragraph (window found by id).
    "replace+300": lambda pg, cdp: (replaced(pg, 300), pg.wait_for_timeout(1500), print("  reader on:", pg.evaluate("() => window.__glossReader.store.getState().cursor ?? null"), pg.evaluate("() => { const e = [...document.querySelectorAll('.prose-read [data-block]')].find(x => x.getBoundingClientRect().bottom > innerHeight * 0.3); return e && e.dataset.block; }"))),
    "font": lambda pg, cdp: pg.evaluate("() => { const S = window.__glossReader.store; const s = S.getState(); S.setState({ settings: { ...s.settings, size: 23 } }); }"),
    "locked-listen": lambda pg, cdp: locked_listen(pg),
    "forced-off-screen": lambda pg, cdp: forced(pg),
    "stuck-card": lambda pg, cdp: stuck(pg),
}

with sync_playwright() as p:
    print(f"book {AID}: {len(BLOCKS)} blocks, saved at {TID}")
    for name, fn in SCENARIOS.items():
        if ONLY and name not in ONLY:
            continue
        b, ctx, pg = fresh(p)
        print(name)
        fn(pg, ctx.new_cdp_session(pg))
        watch(pg, name)
        b.close()
print("FAILED:" if failures else "ALL OK", failures)
sys.exit(1 if failures else 0)
