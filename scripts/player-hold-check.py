"""
Playwright check for the listen player bar's Speed & Sleep Timer sheets,
edge-aware hold-and-drag v2, pill HUD, selection blocking, and layout room.

  npm run dev            # localhost:3100, dev build (window.__glossReader hook is dev-only)
  python scripts/player-hold-check.py
"""
import json, pathlib, sys
from playwright.sync_api import sync_playwright

BASE = "http://localhost:3100"
OUT = pathlib.Path(__file__).parent / "out" / "player-hold"
OUT.mkdir(parents=True, exist_ok=True)


def make_doc():
    blocks = [
        {"id": "b1", "type": "h2", "runs": [{"text": "Chapter 1"}]},
        {"id": "b2", "type": "p", "runs": [{"text": "First paragraph for hold-drag testing in Gloss. Hold and drag controls should never select this prose."}]},
        {"id": "b3", "type": "p", "runs": [{"text": "Second paragraph to give the reader content behind the floating listen player bar."}]},
        {"id": "b4", "type": "h2", "runs": [{"text": "Chapter 2"}]},
        {"id": "b5", "type": "p", "runs": [{"text": "Third paragraph in chapter two."}]},
    ]
    return {"id": "hold-check-book", "title": "Hold check", "blocks": blocks, "origin": "file", "addedAt": 0}


DOC = json.dumps(make_doc())
AID = "hold-check-book"

FAILURES = []


def check(name, cond, detail=""):
    status = "PASS" if cond else "FAIL"
    print(f"  [{status}] {name}" + (f" -- {detail}" if detail else ""))
    if not cond:
        FAILURES.append(f"{name}: {detail}")


def open_reader(p, *, mobile=True, seed_rate=None):
    b = p.chromium.launch()
    ctx = b.new_context(**p.devices["Pixel 7"]) if mobile else b.new_context(viewport={"width": 1280, "height": 800})
    pg = ctx.new_page()
    pg.add_init_script("""
      window.__errs = [];
      addEventListener('error', e => __errs.push(String(e.message)));
      addEventListener('unhandledrejection', e => __errs.push(String(e.reason)));
      window.__vibes = [];
      Object.defineProperty(navigator, 'vibrate', {
        configurable: true,
        value: (pat) => { window.__vibes.push(pat); return true; }
      });
      window.__pointerCancels = 0;
      document.addEventListener('pointercancel', () => { window.__pointerCancels++; }, true);
    """)
    pg.goto(BASE + "/library", wait_until="domcontentloaded")
    pg.wait_for_timeout(800)
    pg.evaluate("""async ([doc, id, seedRate]) => {
      const a = JSON.parse(doc);
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('gloss', 3);
        r.onupgradeneeded = () => {
          for (const n of ['docs','files','format_cache'])
            if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n);
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      await new Promise((res) => {
        const t = db.transaction('docs', 'readwrite');
        t.objectStore('docs').put(a, id);
        t.oncomplete = res;
      });
      localStorage.setItem('gloss:settings', JSON.stringify({ theme: 'night', listen: true }));
      localStorage.removeItem('gloss:sleep-last');
      if (seedRate !== null) localStorage.setItem('gloss:listen-rate', String(seedRate));
      else localStorage.removeItem('gloss:listen-rate');
    }""", [DOC, AID, seed_rate])
    pg.goto(BASE + "/read/" + AID, wait_until="domcontentloaded")
    pg.wait_for_selector(".prose-read [data-block]", timeout=60000)
    pg.wait_for_function("() => window.__glossReader", timeout=30000)
    pg.evaluate("""() => {
      window.__glossReader.listen.setState({ status: 'playing', block: 'b2' });
    }""")
    pg.wait_for_selector(".lbar", timeout=15000)
    pg.wait_for_timeout(350)
    return b, ctx, pg, ctx.new_cdp_session(pg)


def btn_box(pg, selector):
    box = pg.locator(selector).first.bounding_box()
    assert box, f"missing button {selector}"
    return box


def btn_center(pg, selector):
    box = btn_box(pg, selector)
    return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2


def touch_start(cdp, x, y, pid=1):
    cdp.send("Input.dispatchTouchEvent", {
        "type": "touchStart",
        "touchPoints": [{"x": x, "y": y, "id": pid}],
    })


def touch_move(cdp, x, y, pid=1):
    cdp.send("Input.dispatchTouchEvent", {
        "type": "touchMove",
        "touchPoints": [{"x": x, "y": y, "id": pid}],
    })


def touch_end(cdp, pid=1):
    cdp.send("Input.dispatchTouchEvent", {
        "type": "touchEnd",
        "touchPoints": [],
    })


def touch_cancel(cdp, pid=1):
    cdp.send("Input.dispatchTouchEvent", {
        "type": "touchCancel",
        "touchPoints": [],
    })


def dialog_value(pg, label):
    dlg = pg.get_by_role("dialog", name=label)
    if dlg.count() == 0:
        return None
    slider = dlg.get_by_role("slider")
    return float(slider.get_attribute("aria-valuenow"))


def dialog_text(pg, label):
    dlg = pg.get_by_role("dialog", name=label)
    if dlg.count() == 0:
        return None
    return dlg.locator("p.font-serif").inner_text().strip()


def pill_text(pg):
    p = pg.locator("[data-hold-pill]")
    if p.count() == 0:
        return None
    return p.locator(".hold-pill-val").inner_text().strip()


def selection_state(pg):
    return pg.evaluate("""() => {
      const sel = window.getSelection();
      const hl = (CSS && CSS.highlights) ? [...CSS.highlights.keys()] : [];
      return {
        text: sel ? sel.toString() : '',
        ranges: sel ? sel.rangeCount : 0,
        glossSel: hl.includes('gloss-sel'),
        glossListen: hl.includes('gloss-listen'),
        lensOpen: document.querySelectorAll('.lens').length > 0,
        holdClass: document.documentElement.classList.contains('hold-dragging'),
      };
    }""")


def expected_gain(start_x, start_val, vmin, vmax, step, vw, margin=12):
    room_r = max(0, vw - margin - start_x)
    room_l = max(0, start_x - margin)
    steps_r = max(0, round((vmax - start_val) / step))
    steps_l = max(0, round((start_val - vmin) / step))
    clamp = lambda v, lo, hi: max(lo, min(hi, v))
    px_r = clamp(room_r / steps_r, 3, 7) if steps_r > 0 else 6
    px_l = clamp(room_l / steps_l, 3, 7) if steps_l > 0 else 6
    return px_r, px_l


def run_mobile_tests(p):
    print("\n=== Mobile (Pixel 7, real CDP touch) ===")
    b, ctx, pg, cdp = open_reader(p, mobile=True)
    try:
        vw = pg.evaluate("() => window.innerWidth")
        speed_sel = 'button[aria-label^="Playback speed"]'
        sleep_sel = 'button[aria-label^="Sleep timer"]'
        more_sel = 'button[aria-label^="More playback options"]'

        # 0. Touch CSS protections & layout room on 412px phone
        pg.screenshot(path=str(OUT / "mobile-listen-bar.png"))
        styles = pg.evaluate("""([s1, s2]) => {
          return [s1, s2].map(sel => {
            const el = document.querySelector(sel);
            const cs = getComputedStyle(el);
            return {
              sel,
              touchAction: cs.touchAction,
              userSelect: cs.userSelect,
              classList: [...el.classList],
            };
          });
        }""", [speed_sel, sleep_sel])
        for st in styles:
            check(f"css {st['sel']} touch-action/user-select",
                  st["touchAction"] == "none" and st["userSelect"] == "none" and "hold-drag-btn" in st["classList"],
                  str(st))

        for label, sel in [("speed", speed_sel), ("sleep", sleep_sel)]:
            box = btn_box(pg, sel)
            room_l = box["x"]
            room_r = vw - (box["x"] + box["width"])
            check(f"{label} target >= 44px", box["width"] >= 44 and box["height"] >= 44,
                  f"{box['width']:.1f}x{box['height']:.1f}")
            check(f"{label} has >= 100px room both sides (vw={vw})", room_l >= 100 and room_r >= 100,
                  f"left={room_l:.1f} right={room_r:.1f}")

        # Verify More overflow menu opens and contains Pick + Voice
        mx, my = btn_center(pg, more_sel)
        pg.locator(more_sel).click()
        pg.wait_for_timeout(120)
        menu = pg.get_by_role("menu", name="Playback options")
        check("mobile More menu shows Pick + Voices",
              menu.count() == 1 and "Pick a sentence" in menu.inner_text() and "Listening shelf" in menu.inner_text())
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(100)

        # 1. Quick tap (<150ms) opens speed sheet
        x, y = btn_center(pg, speed_sel)
        touch_start(cdp, x, y)
        pg.wait_for_timeout(60)
        touch_end(cdp)
        pg.wait_for_timeout(150)
        check("quick tap opens speed sheet", dialog_value(pg, "Playback speed") == 1.0, str(dialog_value(pg, "Playback speed")))
        pg.screenshot(path=str(OUT / "mobile-speed-sheet.png"))

        # Check tidy speed sheet: no helper line
        dlg_text = pg.get_by_role("dialog", name="Playback speed").inner_text()
        check("speed sheet dropped helper line", "Drag in 0.1" not in dlg_text, repr(dlg_text))

        # Test label & Reset on speed sheet
        pg.get_by_role("dialog", name="Playback speed").locator(".sleep-label-btn", has_text="1.5×").click()
        pg.wait_for_timeout(120)
        check("speed label 1.5× commits", pg.evaluate("() => localStorage.getItem('gloss:listen-rate')") == "1.5")
        pg.get_by_role("button", name="Reset to 1×").click()
        pg.wait_for_timeout(120)
        check("Reset to 1× commits 1", pg.evaluate("() => localStorage.getItem('gloss:listen-rate')") == "1")

        # Rail click sets clean 1.4
        rail = pg.get_by_role("dialog", name="Playback speed").get_by_role("slider").bounding_box()
        pg.mouse.click(rail["x"] + rail["width"] * 0.45, rail["y"] + rail["height"] / 2)
        pg.wait_for_timeout(120)
        check("rail click sets clean 1.4",
              dialog_text(pg, "Playback speed") == "1.4×" and pg.evaluate("() => localStorage.getItem('gloss:listen-rate')") == "1.4")
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(150)

        # 2. Quick tap (<150ms) opens sleep sheet
        sx, sy = btn_center(pg, sleep_sel)
        touch_start(cdp, sx, sy)
        pg.wait_for_timeout(60)
        touch_end(cdp)
        pg.wait_for_timeout(150)
        check("quick tap opens sleep sheet", dialog_value(pg, "Sleep timer") == 30.0, str(dialog_value(pg, "Sleep timer")))
        pg.screenshot(path=str(OUT / "mobile-sleep-sheet.png"))
        pg.locator(".sleep-backdrop").click(position={"x": 20, "y": 20})
        pg.wait_for_timeout(150)
        check("backdrop closes sleep sheet", dialog_value(pg, "Sleep timer") is None)

        # 3. Speed hold-drag v2: pill ONLY (no sheet/backdrop), reaches 2.5× and 0.5× inside viewport
        pg.evaluate("""() => {
          window.__vibes = [];
          window.__pointerCancels = 0;
          window.__rateCommits = [];
          window.__unsubRate = window.__glossReader.listen.subscribe((st, prev) => {
            if (st.rate !== prev.rate) window.__rateCommits.push(st.rate);
          });
        }""")
        x, y = btn_center(pg, speed_sel)
        px_r, px_l = expected_gain(x, 1.4, 0.5, 2.5, 0.1, vw)
        touch_start(cdp, x, y)
        pg.wait_for_timeout(360)
        check("speed hold shows pill ONLY (no sheet/backdrop)",
              pill_text(pg) == "1.4×" and pg.get_by_role("dialog").count() == 0 and pg.locator(".sleep-backdrop").count() == 0,
              f"pill={pill_text(pg)}")
        check("html has hold-dragging class while holding", selection_state(pg)["holdClass"] is True)

        # Drag right to reach 2.5× inside viewport
        cur_x = x
        target_right = min(vw - 12, x + 11 * px_r + 2)
        step = 1
        while cur_x < target_right:
            cur_x = min(target_right, cur_x + px_r)
            touch_move(cdp, cur_x, y)
            # Inject ±2px jitter every other step to verify no stall
            if step % 2 == 0:
                touch_move(cdp, cur_x - 2, y)
                touch_move(cdp, cur_x + 1, y)
                touch_move(cdp, cur_x, y)
            pg.wait_for_timeout(15)
            step += 1
        check("speed hold reaches 2.5× inside viewport with ±2px jitter",
              pill_text(pg) == "2.5×" and cur_x <= vw - 12, f"pill={pill_text(pg)} cur_x={cur_x:.1f}")
        pg.screenshot(path=str(OUT / "mobile-speed-hold-pill.png"))

        # Overshoot past 2.5× by 80px then reverse 1 step -> 2.4× at once!
        over_x = min(vw - 1, cur_x + 80)
        for ox in range(int(cur_x) + 10, int(over_x) + 1, 10):
            touch_move(cdp, ox, y)
            pg.wait_for_timeout(10)
        touch_move(cdp, over_x, y)
        pg.wait_for_timeout(20)
        check("speed stays pinned at 2.5× during overshoot", pill_text(pg) == "2.5×", str(pill_text(pg)))
        touch_move(cdp, over_x - px_l - 0.5, y)
        pg.wait_for_timeout(30)
        check("overshoot + reverse 1 step -> 2.4× at once", pill_text(pg) == "2.4×", str(pill_text(pg)))

        # Drag left to reach 0.5× inside viewport
        target_left = max(12, over_x - 20 * px_l - 4)
        cur_x = over_x - px_l - 0.5
        while cur_x > target_left:
            cur_x = max(target_left, cur_x - px_l)
            touch_move(cdp, cur_x, y)
            pg.wait_for_timeout(15)
        check("speed hold reaches 0.5× inside viewport",
              pill_text(pg) == "0.5×" and cur_x >= 12, f"pill={pill_text(pg)} cur_x={cur_x:.1f}")

        check("speed setRate NOT called while dragging", pg.evaluate("() => window.__rateCommits") == [])

        # Release -> commits 0.5 once, pill fades out, no sheet opens
        touch_end(cdp)
        pg.wait_for_timeout(80)
        check("speed release commits 0.5 once",
              pg.evaluate("() => localStorage.getItem('gloss:listen-rate')") == "0.5"
              and pg.evaluate("() => window.__rateCommits") == [0.5])
        check("hold-dragging class cleared on release", selection_state(pg)["holdClass"] is False)
        pg.wait_for_timeout(380)
        check("speed pill fades out after release", pill_text(pg) is None and pg.get_by_role("dialog").count() == 0)
        vibes = pg.evaluate("() => window.__vibes")
        check("speed hold-drag haptics fired major + ticks + confirm",
              14 in vibes and 8 in vibes and [10, 28, 14] in vibes, str(vibes))
        pg.evaluate("() => window.__unsubRate()")

        # 4. 600ms hold + 40px diagonal drift -> empty selection, no ::highlight, no Lens, no pointercancel
        pg.evaluate("() => { window.__pointerCancels = 0; }")
        x, y = btn_center(pg, speed_sel)
        touch_start(cdp, x, y)
        pg.wait_for_timeout(600)
        for i in range(1, 9):
            touch_move(cdp, x + i * 5, y - i * 5)  # 40px diagonal drift up-right
            pg.wait_for_timeout(20)
        sel = selection_state(pg)
        check("600ms hold + 40px diagonal drift: no selection/highlight/lens/cancel",
              sel["text"] == "" and sel["ranges"] == 0 and not sel["glossSel"] and not sel["glossListen"]
              and not sel["lensOpen"] and pg.evaluate("() => window.__pointerCancels") == 0,
              f"sel={sel} cancels={pg.evaluate('() => window.__pointerCancels')}")
        touch_end(cdp)
        pg.wait_for_timeout(350)

        # 5. Sleep hold-drag v2 from REAL button position: reaches 120 min and 5 min inside viewport
        sx, sy = btn_center(pg, sleep_sel)
        spx_r, spx_l = expected_gain(sx, 30, 5, 120, 5, vw)
        touch_start(cdp, sx, sy)
        pg.wait_for_timeout(360)
        check("sleep hold shows pill ONLY (no sheet/backdrop)",
              pill_text(pg) == "30 min" and pg.get_by_role("dialog").count() == 0 and pg.locator(".sleep-backdrop").count() == 0,
              f"pill={pill_text(pg)}")

        # Drag right to 120 min inside viewport
        cur_x = sx
        target_max = min(vw - 12, sx + 18 * spx_r + 2)
        while cur_x < target_max:
            cur_x = min(target_max, cur_x + spx_r)
            touch_move(cdp, cur_x, sy)
            pg.wait_for_timeout(15)
        check("sleep hold reaches 120 min (2 hr) inside viewport",
              pill_text(pg) == "2 hr" and cur_x <= vw - 12, f"pill={pill_text(pg)} cur_x={cur_x:.1f}")
        pg.screenshot(path=str(OUT / "mobile-sleep-hold-pill.png"))

        # Drag left to 5 min inside viewport
        target_min = max(12, cur_x - 23 * spx_l - 4)
        while cur_x > target_min:
            cur_x = max(target_min, cur_x - spx_l)
            touch_move(cdp, cur_x, sy)
            pg.wait_for_timeout(15)
        check("sleep hold reaches 5 min inside viewport",
              pill_text(pg) == "5 min" and cur_x >= 12, f"pill={pill_text(pg)} cur_x={cur_x:.1f}")
        touch_end(cdp)
        pg.wait_for_timeout(120)
        sleep_ls = pg.evaluate("() => JSON.parse(localStorage.getItem('gloss:sleep-last') || '{}')")
        check("sleep release saves 5 min", sleep_ls.get("lastMinutes") == 5, str(sleep_ls))
        pg.wait_for_timeout(320)
        check("sleep pill fades out after release", pill_text(pg) is None and pg.get_by_role("dialog").count() == 0)

        # 6. touchCancel mid-drag reverts and commits nothing, quick tap still works after
        rate_before = pg.evaluate("() => localStorage.getItem('gloss:listen-rate')") or "1"
        x, y = btn_center(pg, speed_sel)
        touch_start(cdp, x, y)
        pg.wait_for_timeout(360)
        touch_move(cdp, x + 28, y)
        pg.wait_for_timeout(50)
        moved_pill = pill_text(pg)
        check("speed pill moved before cancel", moved_pill is not None and moved_pill != f"{float(rate_before):g}×",
              f"before={rate_before} pill={moved_pill}")
        touch_cancel(cdp)
        pg.wait_for_timeout(150)
        rate_after = pg.evaluate("() => localStorage.getItem('gloss:listen-rate')")
        check("speed touchCancel commits nothing & closes pill",
              pill_text(pg) is None and rate_after == rate_before
              and selection_state(pg)["holdClass"] is False,
              f"pill={pill_text(pg)} before={rate_before} after={rate_after} hold={selection_state(pg)['holdClass']}")
        touch_start(cdp, x, y)
        pg.wait_for_timeout(60)
        touch_end(cdp)
        pg.wait_for_timeout(150)
        check("quick tap works after touchCancel", dialog_value(pg, "Playback speed") == float(rate_before),
              f"dialog={dialog_value(pg, 'Playback speed')} expected={rate_before}")
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(120)

        # 7. Move >8px before hold fires (300ms) -> cancels hold, no pill, no sheet
        touch_start(cdp, x, y)
        pg.wait_for_timeout(80)
        touch_move(cdp, x - 20, y)
        pg.wait_for_timeout(350)
        touch_end(cdp)
        pg.wait_for_timeout(120)
        check("move >8px before hold cancels hold (no pill/sheet)",
              pill_text(pg) is None and pg.get_by_role("dialog").count() == 0)

        errs = pg.evaluate("() => window.__errs")
        check("no mobile runtime errors", errs == [], str(errs))
    finally:
        b.close()


def run_reload_persistence_test(p):
    print("\n=== Persistence (arbitrary rate in [0.5, 2.5]) ===")
    b, ctx, pg, _ = open_reader(p, mobile=True, seed_rate=1.3)
    try:
        rate = pg.evaluate("() => window.__glossReader.listen.getState().rate")
        btn = pg.locator('button[aria-label^="Playback speed"]').inner_text().strip()
        check("savedRate accepts 1.3 on reload", rate == 1.3 and btn == "1.3×", f"rate={rate} btn={btn}")
    finally:
        b.close()

    b, ctx, pg, _ = open_reader(p, mobile=True, seed_rate=3.8)
    try:
        rate = pg.evaluate("() => window.__glossReader.listen.getState().rate")
        check("savedRate rejects out-of-range 3.8 -> 1", rate == 1, f"rate={rate}")
    finally:
        b.close()


def run_desktop_mouse_tests(p):
    print("\n=== Desktop (mouse click & hold-drag) ===")
    b, ctx, pg, _ = open_reader(p, mobile=False)
    try:
        speed_sel = 'button[aria-label^="Playback speed"]'
        sleep_sel = 'button[aria-label^="Sleep timer"]'

        x, y = btn_center(pg, speed_sel)
        pg.mouse.click(x, y)
        pg.wait_for_timeout(150)
        check("desktop click opens speed sheet", dialog_value(pg, "Playback speed") == 1.0)
        pg.screenshot(path=str(OUT / "desktop-speed-sheet.png"))
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(150)

        # Desktop hold-drag shows pill ONLY
        pg.mouse.move(x, y)
        pg.mouse.down()
        pg.wait_for_timeout(360)
        check("desktop hold shows speed pill (no sheet)", pill_text(pg) == "1×" and pg.get_by_role("dialog").count() == 0)
        for dx in (7, 14, 21, 28):
            pg.mouse.move(x + dx, y)
            pg.wait_for_timeout(25)
        check("desktop speed drag right -> 1.4×", pill_text(pg) == "1.4×", str(pill_text(pg)))
        pg.mouse.up()
        pg.wait_for_timeout(120)
        check("desktop speed release saves 1.4", pg.evaluate("() => localStorage.getItem('gloss:listen-rate')") == "1.4")
        pg.wait_for_timeout(320)
        check("desktop speed pill fades out", pill_text(pg) is None)

        # Desktop Escape mid-drag cancels without committing
        pg.mouse.move(x, y)
        pg.mouse.down()
        pg.wait_for_timeout(360)
        pg.mouse.move(x + 35, y)
        pg.wait_for_timeout(40)
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(80)
        pg.mouse.up()
        pg.wait_for_timeout(150)
        check("desktop Escape mid-drag commits nothing & closes pill",
              pill_text(pg) is None and pg.evaluate("() => localStorage.getItem('gloss:listen-rate')") == "1.4")

        errs = pg.evaluate("() => window.__errs")
        check("no desktop runtime errors", errs == [], str(errs))
    finally:
        b.close()


with sync_playwright() as p:
    run_mobile_tests(p)
    run_reload_persistence_test(p)
    run_desktop_mouse_tests(p)

print("\nSUMMARY:", "FAILED" if FAILURES else "ALL PASSED", f"({len(FAILURES)} failures)")
for f in FAILURES:
    print("  -", f)
sys.exit(1 if FAILURES else 0)
