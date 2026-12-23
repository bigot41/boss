"""Where the time goes: marks for first contentful paint, and self-time by function, at 4x CPU slow-down."""
import re,sys,pathlib,tempfile,collections
from playwright.sync_api import sync_playwright
B="http://localhost:3100"; src=pathlib.Path(__file__).with_name("speed.py").read_text(encoding="utf8")
SEED=re.search(r'SEED = """(.*?)"""',src,re.S).group(1); INIT=re.search(r'INIT = """(.*?)"""',src,re.S).group(1); CLICK=re.search(r'CLICK = """(.*?)"""',src,re.S).group(1)
def top(prof,label,wall):
    nodes={n["id"]:n for n in prof["nodes"]}; par={}
    for n in prof["nodes"]:
        for c in n.get("children",[]): par[c]=n["id"]
    selfms=collections.Counter(); tot=collections.Counter()
    for s,d in zip(prof["samples"],prof["timeDeltas"]):
        f=nodes[s]["callFrame"]; selfms[(f["functionName"] or "anon")+"@"+f["url"].split("/")[-1][-16:]+":"+str(f["lineNumber"])+":"+str(f["columnNumber"])]+=d/1000
    print("==",label,round(wall)); print("  ",[(k,round(v)) for k,v in selfms.most_common(14)])
with sync_playwright() as p:
    c=p.chromium.launch_persistent_context(tempfile.mkdtemp(),viewport={"width":412,"height":915},device_scale_factor=3,is_mobile=True,has_touch=True); c.add_init_script(INIT); pg=c.pages[0]; d=c.new_cdp_session(pg)
    pg.goto(B+"/library"); pg.wait_for_timeout(3000); pg.evaluate(SEED); pg.reload(); pg.wait_for_timeout(5000)
    d.send("Emulation.setCPUThrottlingRate",{"rate":4}); d.send("Profiler.enable"); d.send("Profiler.setSamplingInterval",{"interval":500})
    pg.goto(B+"/library"); pg.wait_for_timeout(5000)
    for path,sel in [("/library","[data-book]"),("/","[data-hero-continue]"),("/read/big",".prose-read [data-block]")]:
        d.send("Profiler.start"); pg.goto(B+path,wait_until="commit"); w=pg.evaluate("([s])=>window.__until(s,0)",[sel]); pr=d.send("Profiler.stop")["profile"]; top(pr,"relaunch "+path,w)
        print("   nav:",pg.evaluate("(()=>{const n=performance.getEntriesByType('navigation')[0];const f=performance.getEntriesByName('first-contentful-paint')[0];return {resp:Math.round(n.responseStart),html:Math.round(n.responseEnd),dcl:Math.round(n.domContentLoadedEventEnd),fcp:f&&Math.round(f.startTime)}})()"),"dom",pg.evaluate("document.querySelectorAll('*').length"))
        pg.wait_for_timeout(4000)
    pg.goto(B+"/library"); pg.wait_for_timeout(7000)
    for a,sel in [("a[href='/read/bk1']",".prose-read [data-block]"),("a[href='/read/big']",".prose-read [data-block]"),(".mobile-tab-bar a[href='/']","[data-hero-continue]"),(".mobile-tab-bar a[href='/library']","[data-book]")]:
        d.send("Profiler.start"); w=pg.evaluate(CLICK,[a,sel]); pr=d.send("Profiler.stop")["profile"]; top(pr,"tap "+a,w); pg.wait_for_timeout(1500)
        if "read" in a: pg.go_back(); pg.wait_for_timeout(1500)
