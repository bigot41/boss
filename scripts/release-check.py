"""The offline worker (public/sw.js) across a deploy, against a small pretend server.

A page still open on release 1 asks for a part that only release 1 had. The worker must save release 2 and
have the page start again on it, and must not loop when a file is simply missing.

  python scripts/release-check.py
"""
import http.server, pathlib, threading
from playwright.sync_api import sync_playwright

SW = (pathlib.Path(__file__).parent.parent / "public" / "sw.js").read_bytes()
rel = 1


class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def do_GET(self):
        path = self.path.split("?")[0]
        body, kind, code = b"", "text/html", 200
        if path == "/sw.js": body, kind = SW, "text/javascript"
        elif path in ("/", "/library", "/listen", "/read/shell"):
            body = f"""<script>navigator.serviceWorker.register('/sw.js');
              navigator.serviceWorker.addEventListener('message', e => e.data?.outdated && location.reload());
              sessionStorage.loads = Number(sessionStorage.loads || 0) + 1; window.rel = {rel}</script>
              <script src="/_next/static/main{rel}.js"></script>""".encode()
        elif path in (f"/_next/static/main{rel}.js", f"/_next/static/lazy{rel}.js"): body, kind = b"export {}", "text/javascript"
        else: code = 404
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.end_headers()
        self.wfile.write(body)


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
fails = 0


def check(name, ok, got=""):
    global fails
    fails += not ok
    print("PASS" if ok else "FAIL", name, "" if ok else got)


ASK = "f => import(f).then(() => 'ok', () => 'failed')"
with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page()
    page.goto(f"http://127.0.0.1:{srv.server_port}/library")
    page.evaluate("navigator.serviceWorker.ready")
    page.wait_for_function("navigator.serviceWorker.controller")
    page.reload()
    rel = 2
    check("still on the saved release", page.evaluate("rel") == 1)
    try: page.evaluate(ASK, "/_next/static/lazy1.js")
    except Exception: pass  # the page may start again while this waits
    try: page.wait_for_function("window.rel === 2", timeout=5000)
    except Exception: pass
    check("started again on the new release", page.evaluate("rel") == 2)
    check("its parts load", page.evaluate(ASK, "/_next/static/lazy2.js") == "ok")
    before = page.evaluate("sessionStorage.loads")
    check("a missing file just fails", page.evaluate(ASK, "/_next/static/nothing.js") == "failed")
    page.wait_for_timeout(1000)
    check("and does not restart the page", page.evaluate("sessionStorage.loads") == before)
    b.close()
print(f"{fails} failed")
raise SystemExit(bool(fails))
