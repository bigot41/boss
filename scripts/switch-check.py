"""The app moving onto a newer release by itself (lib/release.ts), with the real built app behind a small proxy
that stamps each page with a release number.

  npm run build, npm start, then: python scripts/switch-check.py
"""
import http.server, threading, urllib.error, urllib.request
from playwright.sync_api import sync_playwright

APP = "http://localhost:3100"
rel = 1


class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def do_GET(self):
        # Asked for as a page, the sign-in service would send this on to its own address first.
        try: r = urllib.request.urlopen(urllib.request.Request(APP + self.path, headers={"Accept": "*/*"}))
        except urllib.error.HTTPError as e: r = e
        body, kind = r.read(), r.headers.get("Content-Type", "")
        if self.path.split("?")[0] in ("/", "/library", "/listen", "/read/shell") and "html" in kind:
            body += f"<script>window.rel = {rel}; sessionStorage.rels = (sessionStorage.rels || '') + {rel}</script>".encode()
        try:
            self.send_response(r.status)
            self.send_header("Content-Type", kind)
            self.end_headers()
            self.wfile.write(body)
        except OSError: pass


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{srv.server_port}"
fails = 0


def check(name, ok, got=""):
    global fails
    fails += not ok
    print("PASS" if ok else "FAIL", name, "" if ok else got)


def case(b, name, path, switches, tap=False, sheet=False):
    """Opens release 1, publishes release 2, opens the app again, and taps it at once or has a sheet open."""
    global rel
    rel = 1
    ctx = b.new_context(viewport={"width": 384, "height": 832})
    page = ctx.new_page()
    page.goto(url + "/library")
    page.wait_for_function("navigator.serviceWorker.controller")
    page.wait_for_function("caches.open('gloss-meta').then(c => c.match('/current')).then(Boolean)")
    page.close()
    rel = 2
    page = ctx.new_page()
    # Nothing is evaluated in the page until the end: the browser counts that as the user's touch.
    if sheet: page.add_init_script("addEventListener('DOMContentLoaded', () => document.body.insertAdjacentHTML('beforeend', '<div role=dialog>open</div>'))")
    page.goto(url + path, wait_until="commit")
    if tap:
        page.wait_for_timeout(150)
        page.mouse.click(5, 400)
    page.wait_for_timeout(9000)
    got = page.evaluate("sessionStorage.rels")
    check(name, got == ("12" if switches else "1"), f"releases shown {got}")
    page.close()
    page = ctx.new_page()
    page.goto(url + path)
    check("  and the next launch is on the new one", page.evaluate("rel") == 2)
    ctx.close()


with sync_playwright() as p:
    b = p.chromium.launch()
    case(b, "an untouched library switches, once", "/library", True)
    case(b, "an untouched home switches, once", "/", True)
    case(b, "a touched screen is left alone", "/library", False, tap=True)
    case(b, "nothing restarts with a sheet open", "/library", False, sheet=True)
    case(b, "nothing restarts in a book", "/read/some-book", False)
    page = b.new_page()
    page.goto(APP + "/library")
    page.wait_for_selector(".lib-title")
    for w in (320, 360, 384, 412, 430):
        page.set_viewport_size({"width": w, "height": 832})
        gap = page.evaluate("""() => {
          const shown = (s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length);
          const h = shown('.lib-title'); h.style.setProperty('--longest', 10); h.textContent = "Penelope's library";
          const r = document.createRange(); r.selectNodeContents(h);
          const add = [...document.querySelectorAll('button')].find((e) => e.getClientRects().length && /^\\s*Add/.test(e.innerText)).getBoundingClientRect();
          return Math.min(...[...r.getClientRects()].filter((t) => t.bottom > add.top && t.top < add.bottom).map((t) => add.left - t.right));
        }""")
        check(f"a long name clears Add at {w}px", gap >= 4, f"gap {gap}")
    b.close()
print(f"{fails} failed")
raise SystemExit(bool(fails))
