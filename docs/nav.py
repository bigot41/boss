"""Shell trial: taps ask the server for nothing, Back works, refresh and offline work."""
import re,sys,pathlib
from playwright.sync_api import sync_playwright
sys.argv=[sys.argv[0]]+(sys.argv[1:] or ["http://localhost:3100"])
B=sys.argv[1]
src=pathlib.Path(__file__).with_name("speed.py").read_text(encoding="utf8")
m=re.search(r'(SEED\w*)\s*=\s*r?"""(.*?)"""',src,re.S)
seed=m.group(2)
fails=0
def ok(n,c,d=""):
    global fails; fails+=not c; print("PASS" if c else "FAIL",n,d)
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={"width":390,"height":844},has_touch=True,is_mobile=True); pg=c.new_page()
    errs=[]; pg.on("pageerror",lambda e:errs.append(str(e)[:300])); pg.on("console",lambda m:m.type=="error" and errs.append(m.text[:300]))
    pg.goto(B+"/library"); pg.wait_for_timeout(1500); pg.evaluate(seed); pg.reload(); pg.wait_for_selector('[data-book]:visible'); pg.wait_for_timeout(6000)
    docs=[]; pg.on("request",lambda r:(r.is_navigation_request() or "_rsc" in r.url or r.headers.get("rsc")) and docs.append(r.url))
    pg.evaluate("window.__same=1")
    pg.evaluate("window.scrollTo(0,900)"); pg.wait_for_timeout(200); y0=pg.evaluate("scrollY")
    pg.click("a[href='/read/bk1']:visible"); pg.wait_for_selector(".prose-read [data-block]"); ok("book opens",pg.url.endswith("/read/bk1"),pg.title())
    pg.go_back(); pg.wait_for_selector("[data-book]:visible"); pg.wait_for_timeout(300); ok("Back to library",pg.url.endswith("/library"),pg.title()); ok("scroll kept",abs(pg.evaluate("scrollY")-y0)<5,f"{y0} {pg.evaluate('scrollY')}")
    pg.click(".mobile-tab-bar a[href='/']:visible"); pg.wait_for_timeout(300); ok("home",pg.url.rstrip('/')==B,pg.title())
    pg.click(".mobile-tab-bar a[href='/listen']:visible"); pg.wait_for_timeout(300); ok("listen",pg.url.endswith("/listen"),pg.title())
    pg.go_back(); pg.wait_for_timeout(300); pg.go_back(); pg.wait_for_timeout(300); ok("two Backs land on library",pg.url.endswith("/library"),pg.url)
    pg.go_forward(); pg.wait_for_timeout(300); ok("forward to home",pg.url.rstrip('/')==B)
    ok("same page the whole way",pg.evaluate("window.__same===1")); ok("no page or route requests",not docs,str(docs[:4]))
    print("sw:",pg.evaluate("(async()=>{const o={};for(const k of await caches.keys())o[k]=(await (await caches.open(k)).keys()).length;return JSON.stringify(o)})()"))
    c.set_offline(True)
    for path,sel in [("/read/bk2",".prose-read [data-block]"),("/library","[data-book]"),("/listen","text=Listen"),("/","[data-hero-continue]")]:
        try: pg.goto(B+path); pg.wait_for_selector(sel,timeout=8000,state="attached"); ok("offline "+path,True)
        except Exception as e: ok("offline "+path,False,str(e)[:200])
    c.set_offline(False)
    print("errors:",*sorted(set(errs)),sep="\n  "); b.close()
print("FAILS",fails)
