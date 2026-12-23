"""Speed baseline: phone viewport, 4x CPU throttle, throwaway profile seeded with 60 books (one of 15,000 paragraphs)."""
import json, statistics, sys, tempfile, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3100"
RUNS = int(sys.argv[2]) if len(sys.argv) > 2 else 3
SLOW = "slow" in sys.argv
if SLOW:
    import slowproxy
    slowproxy.start()

SEED = """async () => {
  const words = 'the count looked across the dark water and thought of the long years he had spent waiting for one clear morning like this'.split(' ');
  const para = (i) => { let s = 'Paragraph ' + i + '. '; for (let k = 0; k < 45 + (i % 40); k++) s += words[(i * 7 + k * 3) % words.length] + ' '; return s.trim() + '.'; };
  const mk = (id, title, n) => ({ id, title, author: 'Author ' + id, origin: 'file', addedAt: 1766200000000,
    blocks: Array.from({ length: n }, (_, i) => i % 130 === 0 ? { id: 'b' + i, type: 'h2', runs: [{ text: 'Chapter ' + (i / 130 + 1) }] } : { id: 'b' + i, type: 'p', runs: [{ text: para(i) }] }) });
  const topics = ['fiction','philosophy','history','science','business'];
  const db = await new Promise((res, rej) => { const r = indexedDB.open('gloss', 3);
    r.onupgradeneeded = () => { for (const n of ['docs','files','format_cache']) if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const lib = [];
  for (let i = 0; i < 60; i++) {
    const id = i === 0 ? 'big' : 'bk' + i; const n = i === 0 ? 15000 : 400;
    await new Promise((res, rej) => { const t = db.transaction('docs', 'readwrite'); t.objectStore('docs').put(mk(id, 'Book number ' + i, n), id); t.oncomplete = res; t.onerror = () => rej(t.error); });
    lib.push({ id, title: 'Book number ' + i, author: 'Author ' + i, words: n * 65, origin: 'file', addedAt: 1766200000000 - (i < 2 ? 900 + i : i) * 1000, topic: topics[i < 2 ? 4 : i % 5], cover: 'none' });
  }
  const prog = { big: { block: 'b9000', pct: 0.6, at: 1766290000000 }, bk1: { block: 'b100', pct: 0.25, at: 1766280000000 } };
  localStorage.setItem('gloss:v1', JSON.stringify({ library: lib, highlights: {}, glosses: {}, briefs: {} }));
  localStorage.setItem('gloss:progress', JSON.stringify(prog));
  localStorage.setItem('gloss:settings', JSON.stringify({ theme: 'paper', listen: true }));
  localStorage.setItem('gloss:library', JSON.stringify({ paintedCovers: false, hiddenSamples: [] }));
  localStorage.setItem('gloss:hinted', '1');
}"""

INIT = """
window.__lt = []; try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lt.push(e.duration) }).observe({ type: 'longtask', buffered: true }); } catch {}
window.__until = (sel, t0) => new Promise(r => { const go = () => { const e = document.querySelector(sel); if (e && e.getClientRects().length) requestAnimationFrame(() => r(performance.now() - t0)); else requestAnimationFrame(go) }; go() });
"""
WAIT = "([sel]) => window.__until(sel, 0)"
CLICK = """async ([btn, sel]) => { const e = [...document.querySelectorAll(btn)].find(x => x.getClientRects().length); if (!e) return -1; const t0 = performance.now(); e.click(); return await window.__until(sel, t0); }"""

BOOK = "[data-book]"
PARA = ".prose-read [data-block]"
out = {}


def add(k, v):
    out.setdefault(k, []).append(round(v))


with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(tempfile.mkdtemp(), viewport={"width": 412, "height": 915}, device_scale_factor=3, is_mobile=True, has_touch=True, **({"proxy": {"server": "http://127.0.0.1:8899"}} if SLOW else {}))
    ctx.set_default_navigation_timeout(120000)
    ctx.add_init_script(INIT)
    pg = ctx.pages[0]
    cdp = ctx.new_cdp_session(pg)
    bytes_ = {"js": 0, "font": 0, "css": 0, "other": 0, "clerk": 0}
    reqs = {}
    cdp.send("Network.enable")
    cdp.on("Network.responseReceived", lambda e: reqs.__setitem__(e["requestId"], (e["response"]["url"], e["type"])))

    def fin(e):
        u, t = reqs.get(e["requestId"], ("", ""))
        k = "clerk" if "clerk" in u else {"Script": "js", "Font": "font", "Stylesheet": "css"}.get(t, "other")
        bytes_[k] += e["encodedDataLength"]

    cdp.on("Network.loadingFinished", fin)
    pg.goto(BASE + "/library", wait_until="load")
    pg.wait_for_timeout(4000)
    print("first visit KB:", {k: round(v / 1024) for k, v in bytes_.items()})
    pg.evaluate(SEED)
    pg.reload(wait_until="load")
    pg.wait_for_timeout(5000)
    cdp.send("Emulation.setCPUThrottlingRate", {"rate": 4})
    for _ in range(RUNS):
        for path, sel, name in [("/library", BOOK, "relaunch: library shows books"), ("/", "[data-hero-continue]", "relaunch: home shows Continue"), ("/read/bk1", PARA, "relaunch: short book text"), ("/read/big", PARA, "relaunch: 15k-para book text")]:
            pg.goto(BASE + path, wait_until="commit")
            add(name, pg.evaluate(WAIT, [sel]))
            pg.wait_for_timeout(2500)
            add(name + " (blocked ms)", sum(pg.evaluate("window.__lt")))
        pg.goto(BASE + "/library", wait_until="load")
        pg.wait_for_timeout(3000)
        add("tap: open short book", pg.evaluate(CLICK, ["a[href='/read/bk1']", PARA]))
        pg.goto(BASE + "/library", wait_until="load")
        pg.wait_for_timeout(3000)
        add("tap: open 15k book", pg.evaluate(CLICK, ["a[href='/read/big']", PARA]))
        pg.goto(BASE + "/library", wait_until="load")
        pg.wait_for_timeout(3000)
        add("tap: Library to Home", pg.evaluate(CLICK, [".mobile-tab-bar a[href='/']", "[data-hero-continue]"]))
        pg.wait_for_timeout(1500)
        add("tap: Home to Library", pg.evaluate(CLICK, [".mobile-tab-bar a[href='/library']", BOOK]))
        pg.wait_for_timeout(1500)
        add("tap: Library to Listen", pg.evaluate(CLICK, [".mobile-tab-bar a[href='/listen']", ".mobile-tab[href='/listen'][aria-current=page]"]))
        pg.wait_for_timeout(1000)
    ctx.close()

for k, v in out.items():
    print(f"{k:48s} median {round(statistics.median(v)):6d} ms   {v}")
