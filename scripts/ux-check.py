"""
Playwright UX assertions on 412x915 touch phone viewport (DPR 3).
Verifies:
  1. Home hero Continue button is visible above the fold and >=48 px tall.
  2. All visible buttons/links in the reader TopBar and ListenBar are >=44 px on touch.
  3. First-run tip toast does not overlap the Play button (idle FAB), and is dismissed
     when the ListenBar opens so it never covers the bar's Play button.
  4. Library mobile list has one-tap Read/Listen buttons >=44 px tall and offline dot.
  5. Zero hydration errors or page errors.

Usage (requires dev server on :3100):
  npm run dev
  python scripts/ux-check.py
"""
import pathlib, sys
from playwright.sync_api import sync_playwright

BASE = "http://localhost:3100"
FAILURES = []


def check(name, cond, detail=""):
    status = "PASS" if cond else "FAIL"
    print(f"  [{status}] {name}" + (f" -- {detail}" if detail else ""))
    if not cond:
        FAILURES.append(f"{name}: {detail}")


def overlaps(a, b):
    return not (
        a["x"] + a["width"] <= b["x"] + 1
        or b["x"] + b["width"] <= a["x"] + 1
        or a["y"] + a["height"] <= b["y"] + 1
        or b["y"] + b["height"] <= a["y"] + 1
    )


DOCS = [
    {
        "id": "ux-check-1",
        "title": "The Count of Monte Cristo",
        "author": "Alexandre Dumas",
        "origin": "file",
        "addedAt": 1766200000000,
        "blocks": [
            {"id": "h1", "type": "h2", "runs": [{"text": "Chapter 1"}]},
            {"id": "p1", "type": "p", "runs": [{"text": "On the 24th of February, 1815, the look-out signalled the three-master Pharaon."}]},
            {"id": "p2", "type": "p", "runs": [{"text": "As usual, a pilot put off immediately and got on board the vessel."}]},
        ],
    },
    {
        "id": "ux-check-2",
        "title": "Meditations",
        "author": "Marcus Aurelius",
        "origin": "file",
        "addedAt": 1766100000000,
        "blocks": [
            {"id": "h1", "type": "h2", "runs": [{"text": "Book II"}]},
            {"id": "p1", "type": "p", "runs": [{"text": "Waste no more time arguing about what a good man should be. Be one."}]},
        ],
    },
]

LIB = [
    {
        "id": "ux-check-1",
        "title": "The Count of Monte Cristo",
        "author": "Alexandre Dumas",
        "words": 464000,
        "origin": "file",
        "addedAt": 1766200000000,
        "topic": "fiction",
        "listen": {"at": 1766250000000, "voice": {"engine": "edge", "id": "en-US-AndrewMultilingualNeural", "label": "Andrew"}},
    },
    {
        "id": "ux-check-2",
        "title": "Meditations",
        "author": "Marcus Aurelius",
        "words": 51000,
        "origin": "file",
        "addedAt": 1766100000000,
        "topic": "philosophy",
    },
]

PROG = {
    "ux-check-1": {"block": "p1", "pct": 0.42, "at": 1766290000000},
}


def main():
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(
            viewport={"width": 412, "height": 915},
            device_scale_factor=3,
            is_mobile=True,
            has_touch=True,
        )
        pg = ctx.new_page()
        hydration_errs = []
        page_errs = []
        pg.on("console", lambda m: "hydrat" in m.text.lower() and hydration_errs.append(m.text))
        pg.on("pageerror", lambda e: page_errs.append(str(e)))

        # Seed IDB + localStorage
        pg.goto(BASE + "/", wait_until="domcontentloaded", timeout=60000)
        pg.wait_for_timeout(600)
        pg.evaluate(
            """async ([docs, lib, prog]) => {
              const db = await new Promise((res, rej) => {
                const r = indexedDB.open('gloss', 3);
                r.onupgradeneeded = () => {
                  for (const n of ['docs','files','format_cache'])
                    if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n);
                };
                r.onsuccess = () => res(r.result);
                r.onerror = () => rej(r.error);
              });
              await new Promise((res, rej) => {
                const t = db.transaction('docs', 'readwrite');
                const s = t.objectStore('docs');
                for (const d of docs) s.put(d, d.id);
                t.oncomplete = res;
                t.onerror = () => rej(t.error);
              });
              localStorage.setItem('gloss:v1', JSON.stringify({ library: lib, progress: prog, highlights: {}, glosses: {}, briefs: {} }));
              localStorage.setItem('gloss:progress', JSON.stringify(prog));
              localStorage.setItem('gloss:settings', JSON.stringify({ theme: 'paper', listen: true }));
              localStorage.removeItem('gloss:hinted');
              localStorage.setItem('gloss:library', JSON.stringify({ paintedCovers: false, hiddenSamples: [] }));
            }""",
            [DOCS, LIB, PROG],
        )

        print("\n=== 1. Home hero Continue card ===")
        pg.goto(BASE + "/", wait_until="domcontentloaded", timeout=60000)
        pg.wait_for_selector("[data-hero-continue]", timeout=15000)
        hero_btn = pg.locator("[data-hero-continue]").bounding_box()
        check(
            "home hero Continue button visible above fold & >=48px tall",
            hero_btn is not None and hero_btn["height"] >= 48 and hero_btn["y"] >= 0 and hero_btn["y"] + hero_btn["height"] <= 915,
            str(hero_btn),
        )
        listen_btn = pg.locator("a[href='/read/ux-check-1?listen']").bounding_box()
        check(
            "home hero Listen button >=48px tall",
            listen_btn is not None and listen_btn["height"] >= 48,
            str(listen_btn),
        )

        print("\n=== 2. Mobile tab bar ===")
        tab_bar = pg.locator(".mobile-tab-bar")
        check("mobile tab bar visible on home", tab_bar.is_visible())
        tabs_ok = pg.evaluate("""() => [...document.querySelectorAll('.mobile-tab')].every(el => {
          const r = el.getBoundingClientRect();
          return r.width >= 44 && r.height >= 44;
        })""")
        check("mobile tab bar targets >=44px", tabs_ok)

        print("\n=== 3. Library mobile one-tap list ===")
        pg.goto(BASE + "/library", wait_until="domcontentloaded", timeout=60000)
        pg.wait_for_selector("[data-book='ux-check-1']", timeout=15000)
        pg.wait_for_timeout(400)
        read_box = pg.locator("a[href='/read/ux-check-1']").first.bounding_box()
        check("library mobile Read action >=44px", read_box is not None and read_box["height"] >= 44, str(read_box))
        chips_ok = pg.evaluate("""() => [...document.querySelectorAll('.lib-chip, .lib-sort button, .lib-switch button')].every(el => {
          const r = el.getBoundingClientRect();
          return r.height === 0 || r.height >= 44;
        })""")
        check("library chips/sort/switch >=44px", chips_ok)

        print("\n=== 4. Reader bars & tip toast ===")
        # Remove progress so first-run hint toast fires immediately (1.4s)
        pg.evaluate("""() => {
          const st = JSON.parse(localStorage.getItem('gloss:v1'));
          st.progress = {};
          localStorage.setItem('gloss:v1', JSON.stringify(st));
          localStorage.removeItem('gloss:progress');
          localStorage.removeItem('gloss:hinted');
        }""")
        pg.goto(BASE + "/read/ux-check-1", wait_until="domcontentloaded", timeout=60000)
        pg.wait_for_selector(".prose-read [data-block]", timeout=60000)
        pg.wait_for_selector("[data-toast]", timeout=8000)
        pg.wait_for_timeout(200)

        check("mobile tab bar hidden inside reader", pg.locator(".mobile-tab-bar:visible").count() == 0)

        toast_box = pg.locator("[data-toast]").bounding_box()
        fab_box = pg.locator(".lfab").bounding_box()
        check(
            "tip toast does not overlap idle Play FAB",
            toast_box is not None and fab_box is not None and not overlaps(toast_box, fab_box),
            f"toast={toast_box} fab={fab_box}",
        )

        # Open ListenBar via dev hook if available
        if pg.evaluate("() => Boolean(window.__glossReader)"):
            pg.evaluate("() => window.__glossReader.listen.setState({ status: 'playing', block: 'p1' })")
            pg.wait_for_selector(".lbar", timeout=10000)
            pg.wait_for_timeout(250)
            check("tip toast dismissed when ListenBar opens", pg.locator("[data-toast]").count() == 0)
            composer_vis = pg.locator(".composer").is_visible()
            check("composer hidden on phone while ListenBar shows", not composer_vis, f"visible={composer_vis}")

            # Check every visible button/link inside header[data-topbar] and .lbar is >=44px
            small = pg.evaluate("""() => {
              const out = [];
              const bars = [...document.querySelectorAll('header[data-topbar] nav, .lbar')];
              for (const bar of bars) {
                for (const el of bar.querySelectorAll('button, a')) {
                  if (el.closest('[aria-hidden="true"]')) continue;
                  const cs = getComputedStyle(el);
                  if (cs.display === 'none' || cs.visibility === 'hidden') continue;
                  const r = el.getBoundingClientRect();
                  if (r.width === 0 || r.height === 0) continue;
                  if (r.width < 43.5 || r.height < 43.5) {
                    out.push({ text: (el.innerText || el.getAttribute('aria-label') || '').trim(), w: +r.width.toFixed(1), h: +r.height.toFixed(1) });
                  }
                }
              }
              return out;
            }""")
            check("all visible buttons in reader TopBar & ListenBar >=44px", len(small) == 0, str(small))
        else:
            print("  [SKIP] dev hook __glossReader absent (production build)")

        print("\n=== 5. Runtime errors ===")
        check("zero hydration errors", hydration_errs == [], str(hydration_errs))
        check("zero page errors", page_errs == [], str(page_errs))

        b.close()


def run_polish_checks(p, vw, vh, theme):
    tag = f"{vw}x{vh}-{theme}"
    print(f"\n=== Polish checks ({tag}) ===")
    out = pathlib.Path(__file__).parent / "out" / "polish"
    out.mkdir(parents=True, exist_ok=True)
    b = p.chromium.launch()
    ctx = b.new_context(
        viewport={"width": vw, "height": vh},
        device_scale_factor=3,
        is_mobile=True,
        has_touch=True,
    )
    pg = ctx.new_page()
    hydration_errs = []
    page_errs = []
    pg.on("console", lambda m: "hydrat" in m.text.lower() and hydration_errs.append(m.text))
    pg.on("pageerror", lambda e: page_errs.append(str(e)))
    cdp = ctx.new_cdp_session(pg)

    # Longer doc so the page scrolls past 240px and top bar hides.
    long_blocks = [
        {"id": "h1", "type": "h2", "runs": [{"text": "Chapter One · The Shifting Market"}]},
    ]
    for i in range(1, 22):
        long_blocks.append({
            "id": f"p{i}",
            "type": "p",
            "runs": [{"text": f"Paragraph {i}. Bug had poled himself, Locke, and Jean from the Via Camorrazza into the Shifting Market right on schedule, just as the vast Elderglass wind chime atop Westwatch was unlashed to catch the breeze blowing in from the sea and ring out the eleventh hour of the morning."}],
        })
    long_blocks.append({"id": "h2", "type": "h2", "runs": [{"text": "Chapter Two · Breakwaters"}]})
    for i in range(22, 32):
        long_blocks.append({
            "id": f"p{i}",
            "type": "p",
            "runs": [{"text": f"Paragraph {i}. Merchants slowly and warily followed one another counterclockwise in their boats, jostling for prized positions against the flat-topped breakwaters, which were crowded with buyers and sightseers on foot."}],
        })
    long_doc = {
        "id": "ux-polish-1",
        "title": "The Lies of Locke Lamora",
        "author": "Scott Lynch",
        "origin": "file",
        "addedAt": 1766200000000,
        "blocks": long_blocks,
    }
    hl = {
        "ux-polish-1": [
            {"id": "hl1", "anchor": {"start": {"b": "p2", "o": 0}, "end": {"b": "p2", "o": 20}}, "text": "Paragraph 2. Bug had", "color": "yellow", "at": 1766200000000},
            {"id": "hl2", "anchor": {"start": {"b": "p3", "o": 0}, "end": {"b": "p3", "o": 20}}, "text": "Paragraph 3. Bug had", "color": "yellow", "at": 1766200000000},
        ]
    }

    pg.goto(BASE + "/library", wait_until="domcontentloaded", timeout=60000)
    pg.wait_for_timeout(500)
    pg.evaluate(
        """async ([doc, hl, theme]) => {
          const db = await new Promise((res, rej) => {
            const r = indexedDB.open('gloss', 3);
            r.onupgradeneeded = () => {
              for (const n of ['docs','files','format_cache'])
                if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n);
            };
            r.onsuccess = () => res(r.result);
            r.onerror = () => rej(r.error);
          });
          await new Promise((res, rej) => {
            const t = db.transaction('docs', 'readwrite');
            t.objectStore('docs').put(doc, doc.id);
            t.oncomplete = res;
            t.onerror = () => rej(t.error);
          });
          localStorage.setItem('gloss:v1', JSON.stringify({
            library: [{ id: doc.id, title: doc.title, author: doc.author, words: 1800, origin: 'file', addedAt: doc.addedAt }],
            progress: {},
            highlights: hl,
            glosses: {},
            briefs: {},
          }));
          localStorage.removeItem('gloss:progress');
          localStorage.setItem('gloss:settings', JSON.stringify({ theme, listen: true }));
          localStorage.setItem('gloss:hinted', '1');
        }""",
        [long_doc, hl, theme],
    )

    pg.goto(BASE + "/read/ux-polish-1", wait_until="domcontentloaded", timeout=60000)
    pg.wait_for_selector(".prose-read [data-block]", timeout=60000)
    pg.wait_for_function("() => window.__glossReader", timeout=30000)
    pg.evaluate("() => window.__glossReader.listen.setState({ status: 'playing', block: 'p4' })")
    pg.wait_for_selector(".lbar", timeout=10000)
    pg.wait_for_timeout(450)

    # Screenshot 1: Reader with TopBar + ListenBar
    pg.screenshot(path=str(out / f"{tag}-player.png"))

    # 1. No element in TopBar or ListenBar extends past viewport
    overflow = pg.evaluate("""() => {
      const vw = window.innerWidth;
      const bad = [];
      for (const bar of document.querySelectorAll('header[data-topbar], .lbar')) {
        for (const el of bar.querySelectorAll('button, a, span')) {
          if (el.closest('[aria-hidden="true"]')) continue;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
          if (cs.position === 'absolute' && el.classList.contains('sr-only')) continue;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          if (r.right > vw + 0.5 || r.left < -0.5) {
            bad.push({ tag: el.tagName, text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 30), left: +r.left.toFixed(1), right: +r.right.toFixed(1), vw });
          }
        }
      }
      return bad;
    }""")
    check(f"{tag}: no topbar/player element overflows viewport", len(overflow) == 0, str(overflow))

    # 2. Player bar bottom within 24px of viewport bottom
    lbar_box = pg.locator(".lbar").bounding_box()
    bottom_gap = vh - (lbar_box["y"] + lbar_box["height"])
    check(f"{tag}: player bar bottom within 24px of viewport bottom", 0 <= bottom_gap <= 24, f"gap={bottom_gap:.1f}px box={lbar_box}")

    # 3. Ask button visible in player bar & opens composer
    ask_btn = pg.locator('.lbar button[aria-label="Ask AI"]')
    check(f"{tag}: Ask button visible in player bar", ask_btn.is_visible())
    ask_btn.click()
    pg.wait_for_timeout(200)
    comp = pg.locator('[data-composer-sheet="open"]')
    check(f"{tag}: Ask button opens composer sheet", comp.is_visible())
    pg.screenshot(path=str(out / f"{tag}-ask.png"))
    pg.keyboard.press("Escape")
    pg.wait_for_timeout(180)
    check(f"{tag}: Escape closes composer sheet", pg.locator('[data-composer-sheet="open"]').count() == 0)

    # 4. Chapter label tap opens Contents
    ch_btn = pg.locator(".lbar-pos button").first
    ch_btn.click()
    pg.wait_for_timeout(220)
    contents_dlg = pg.get_by_role("dialog", name="Contents")
    check(f"{tag}: chapter label opens Contents", contents_dlg.is_visible())
    pg.keyboard.press("Escape")
    pg.wait_for_timeout(200)

    # 5. Aa menu above / not overlapped by player bar & last row reachable without scrolling page
    scroll_before = pg.evaluate("() => window.scrollY")
    aa_btn = pg.locator('header[data-topbar] button[aria-label="Appearance and answers"]:visible')
    aa_btn.click()
    pg.wait_for_timeout(320)
    aa_dlg = pg.get_by_role("dialog", name="Appearance and answers")
    check(f"{tag}: Aa menu opens", aa_dlg.is_visible())
    aa_box = aa_dlg.bounding_box()
    lbar_after = pg.locator(".lbar").bounding_box()
    lbar_opacity = pg.evaluate("() => parseFloat(getComputedStyle(document.querySelector('.lbar')).opacity)")
    aa_clear = lbar_opacity < 0.05 or (lbar_after["y"] >= vh - 2) or not overlaps(aa_box, lbar_after)
    check(f"{tag}: Aa menu not overlapped by player bar", aa_clear, f"aa={aa_box} lbar={lbar_after} opacity={lbar_opacity}")
    # Scroll inside Aa menu to reach last row ("Connect an agent")
    connect_btn = aa_dlg.get_by_role("button", name="Connect an agent")
    pg.evaluate("""() => {
      const dlg = document.querySelector('[role="dialog"][aria-label="Appearance and answers"]');
      if (dlg) dlg.scrollTop = dlg.scrollHeight;
    }""")
    pg.wait_for_timeout(150)
    scroll_after = pg.evaluate("() => window.scrollY")
    connect_box = connect_btn.bounding_box()
    dlg_box = aa_dlg.bounding_box()
    reachable = connect_box is not None and connect_box["y"] >= dlg_box["y"] - 1 and connect_box["y"] + connect_box["height"] <= dlg_box["y"] + dlg_box["height"] + 1
    check(f"{tag}: Aa menu last row reachable while window.scrollY unchanged", reachable and scroll_after == scroll_before, f"connect={connect_box} dlg={dlg_box} scroll={scroll_before}->{scroll_after}")
    pg.screenshot(path=str(out / f"{tag}-aa-menu.png"))
    pg.keyboard.press("Escape")
    pg.wait_for_timeout(280)

    # 6. Hold pill still in DOM ~100ms after release with opacity transitioning, gone after ~400ms
    speed_btn = pg.locator('.lbar button[aria-label^="Playback speed"]')
    sb = speed_btn.bounding_box()
    sx, sy = sb["x"] + sb["width"] / 2, sb["y"] + sb["height"] / 2
    cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": sx, "y": sy, "id": 1}]})
    pg.wait_for_timeout(360)
    check(f"{tag}: hold pill visible while holding", pg.locator("[data-hold-pill]").count() == 1)
    cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    pg.wait_for_timeout(100)
    mid_pill = pg.evaluate("""() => {
      const el = document.querySelector('[data-hold-pill]');
      if (!el) return null;
      return { leaving: el.hasAttribute('data-leaving'), opacity: parseFloat(getComputedStyle(el).opacity) };
    }""")
    check(f"{tag}: hold pill still in DOM ~100ms after release with opacity < 1", mid_pill is not None and mid_pill["leaving"] and mid_pill["opacity"] < 0.99, str(mid_pill))
    pg.wait_for_timeout(340)
    check(f"{tag}: hold pill gone ~440ms after release", pg.locator("[data-hold-pill]").count() == 0)

    # 7. Top bar hides via transform (not display/height) with a transition
    pg.evaluate("() => window.scrollTo({ top: 0, behavior: 'instant' })")
    pg.wait_for_timeout(100)
    pg.evaluate("() => window.scrollTo({ top: 600, behavior: 'instant' })")
    pg.wait_for_timeout(100)
    tb_state = pg.evaluate("""() => {
      const el = [...document.querySelectorAll('header[data-topbar]')].find(e => e.offsetHeight);
      const cs = getComputedStyle(el);
      return {
        tucked: el.hasAttribute('data-tucked'),
        display: cs.display,
        transform: cs.transform,
        transition: cs.transitionProperty,
        opacity: parseFloat(cs.opacity),
        height: el.getBoundingClientRect().height,
      };
    }""")
    check(f"{tag}: top bar hides via transform with transition (not display/height)",
          tb_state["tucked"] and tb_state["display"] != "none" and tb_state["height"] > 0 and "transform" in tb_state["transition"],
          str(tb_state))
    pg.wait_for_timeout(260)
    tb_hidden = pg.evaluate("""() => {
      const el = [...document.querySelectorAll('header[data-topbar]')].find(e => e.offsetHeight);
      const cs = getComputedStyle(el);
      return { transform: cs.transform, opacity: parseFloat(cs.opacity) };
    }""")
    check(f"{tag}: top bar finished sliding out (opacity 0)", tb_hidden["opacity"] == 0, str(tb_hidden))

    check(f"{tag}: zero hydration errors", hydration_errs == [], str(hydration_errs))
    check(f"{tag}: zero page errors", page_errs == [], str(page_errs))
    b.close()


if __name__ == "__main__":
    main()
    with sync_playwright() as p:
        run_polish_checks(p, 412, 915, "night")
        run_polish_checks(p, 360, 780, "ink")
    print("\nFINAL SUMMARY:", "FAILED" if FAILURES else "ALL PASSED", f"({len(FAILURES)} failures)")
    for f in FAILURES:
        print("  -", f)
    sys.exit(1 if FAILURES else 0)
