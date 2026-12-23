"""The player in a real browser, with a pretend voice: play, pause while loading, errors and retry, blocked sound, sleep.
Run against a built app on port 3100. Needs ffmpeg once for the clip."""
import re,pathlib,subprocess,sys,time
from playwright.sync_api import sync_playwright
B="http://localhost:3100"; root=pathlib.Path(__file__).resolve().parent.parent
seed=re.search(r'SEED = """(.*?)"""',(root/"docs/speed.py").read_text(encoding="utf8"),re.S).group(1)
clip=root/".next/six.mp3"
if not clip.exists(): subprocess.run(["ffmpeg","-loglevel","error","-y","-f","lavfi","-i","sine=frequency=300:duration=6","-ac","1","-ar","24000","-b:a","48k",str(clip)],check=True)
mp3=clip.read_bytes(); fails=0
def ok(n,c,d=""):
    global fails; fails+=not c; print("PASS" if c else "FAIL",n,d)
def run(p,mode):
    # "clips": browsers without a growing track (older iPhones) play passage by passage.
    b=p.chromium.launch(args=["--autoplay-policy="+"no-user-gesture-required"])
    c=b.new_context(viewport={"width":390,"height":844},has_touch=True,is_mobile=True,service_workers="block"); pg=c.new_page()
    if mode=="clips": pg.add_init_script("delete window.MediaSource; delete window.ManagedMediaSource; window.MediaSource=undefined; window.ManagedMediaSource=undefined")
    pg.add_init_script("const f=window.fetch; window.fetch=async(...a)=>{ if(String(a[0]).includes('/api/speak')) await new Promise(r=>setTimeout(r,+(sessionStorage.slow||0))); return f(...a) }")
    # The test tool itself counts as a tap, so the browser's refusal is acted out: no sound until a real click.
    if mode=="blocked": pg.add_init_script("const P=HTMLMediaElement.prototype.play; let ok=false; addEventListener('click',()=>ok=true,true); HTMLMediaElement.prototype.play=function(){ return ok?P.call(this):Promise.reject(new DOMException('no tap','NotAllowedError')) }")
    errs=[]; pg.on("pageerror",lambda e:errs.append(str(e)[:200])); how={"fail":False}
    def voice(r):
        if how["fail"]: return r.abort()
        r.fulfill(body=mp3,content_type="audio/mpeg")
    c.route("**/api/speak**",voice)
    pg.goto(B+"/library"); pg.wait_for_timeout(1200); pg.evaluate(seed); pg.evaluate("localStorage.removeItem('gloss:shelf')")
    label=lambda: pg.evaluate("document.querySelector('.lbar .size-14')?.getAttribute('aria-label')")
    spin=lambda: pg.evaluate("!!document.querySelector('.lbar .size-14 .animate-spin')")
    tap=lambda: pg.evaluate("document.querySelector('.lbar .size-14').click()")
    def until(f,ms=9000):
        t=time.time()
        while time.time()-t<ms/1000:
            if f(): return True
            pg.wait_for_timeout(100)
        return False
    playing=lambda: label()=="Pause" and not spin()
    pg.goto(B+"/read/bk2?listen"); pg.wait_for_selector(".lbar",timeout=15000)
    if mode=="blocked":
        ok("blocked: asks for a tap instead of spinning",until(lambda: label()=="Play" and "Tap play" in pg.inner_text(".lbar")),str(label()))
        pg.click(".lbar .size-14"); ok("blocked: one tap plays",until(playing),str(label())); b.close(); return
    ok(mode+": plays",until(playing),f"{label()} spin={spin()}")
    tap(); pg.wait_for_timeout(300); ok(mode+": pauses",label()=="Play"); pg.wait_for_timeout(1200); ok(mode+": stays paused",label()=="Play")
    tap(); ok(mode+": plays again",until(playing,3000))
    pg.wait_for_timeout(8000); ok(mode+": goes on to the next passage",playing(),f"{label()} spin={spin()}")
    pg.click(".lbar [aria-label='Stop reading aloud']"); pg.wait_for_timeout(500); ok(mode+": stop closes it",pg.locator(".lbar").count()==0)
    # pause while loading holds
    pg.evaluate("indexedDB.deleteDatabase('gloss-audio')"); pg.evaluate("sessionStorage.slow=4000"); pg.goto(B+"/read/bk3?listen"); pg.wait_for_selector(".lbar"); pg.wait_for_timeout(300)
    ok(mode+": loading shows as loading",spin() and label()=="Pause",str(label())); tap(); pg.wait_for_timeout(6000)
    ok(mode+": pausing while it loads holds",label()=="Play" and not spin(),str(label()))
    tap(); ok(mode+": then plays on a tap",until(playing),str(label()))
    # failure and retry
    pg.evaluate("sessionStorage.slow=0"); how["fail"]=True; pg.goto(B+"/read/bk4?listen"); pg.wait_for_selector(".lbar")
    bad=until(lambda: label()=="Try again",30000); ok(mode+": a failure says so",bad,pg.inner_text(".lbar .lbar-pos") if bad else str(label()))
    pg.wait_for_timeout(1500); ok(mode+": and stays put",label()=="Try again")
    how["fail"]=False; tap(); ok(mode+": try again plays",until(playing,12000),str(label()))
    print("  errors:",errs); fails_=len(errs); ok(mode+": no page errors",not errs); b.close()
with sync_playwright() as p:
    for m in (sys.argv[1:] or ["track","clips","blocked"]): run(p,m)
print("FAILS",fails)
