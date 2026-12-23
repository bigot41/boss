"""Offline downloads and Drive, against a pretend Google Drive."""
import json,re,pathlib,sys
from playwright.sync_api import sync_playwright
B="http://localhost:3100"; src=pathlib.Path(__file__).with_name("speed.py").read_text(encoding="utf8"); seed=re.search(r'SEED = """(.*?)"""',src,re.S).group(1)
fails=0
def ok(n,c,d=""):
    global fails; fails+=not c; print("PASS" if c else "FAIL",n,d)
drive={"mode":"on"}
clips=[f"big|fish:v1|k{i}" for i in range(12)]+["big|heygen:v2|x"]
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={"width":390,"height":844},has_touch=True,is_mobile=True,service_workers="block"); pg=c.new_page()
    errs=[]; pg.on("pageerror",lambda e:errs.append(str(e)[:300]))
    def token(r):
        m=drive["mode"]; r.fulfill(json={"connected":True,"token":"t","folder":"f","expiresIn":3600} if m in("on","full") else {"connected":False,"why":m})
    c.route("**/api/drive/token**",token)
    def g(r):
        u=r.request.url; h={"access-control-allow-origin":"*","access-control-allow-headers":"*"}
        if r.request.method=="OPTIONS": return r.fulfill(status=204,headers=h)
        if "alt=media" in u: return r.fulfill(body=b"x"*400000,headers=h,content_type="audio/mpeg")
        r.fulfill(json={"files":[{"id":f"id{i}","name":k+".audio"} for i,k in enumerate(clips)]},headers=h)
    c.route("https://www.googleapis.com/**",g)
    pg.goto(B+"/library"); pg.wait_for_timeout(1500); pg.evaluate(seed); pg.evaluate("localStorage.removeItem('gloss:shelf')"); pg.reload(); pg.wait_for_selector("[data-book]:visible"); pg.wait_for_timeout(9000)
    t=json.loads(pg.evaluate("localStorage['gloss:audio-size']||'{}'")); ok("current book's audio came down, one voice",t.get("big",{}).get("clips")==12,str(t))
    pg.click("button[aria-haspopup=dialog]:has-text(\"on this device\"):visible"); pg.wait_for_selector("[role=dialog]"); pg.wait_for_timeout(800); pg.screenshot(path="../.next/onphone.png")
    ok("Drive says connected",pg.get_attribute("[role=dialog] [data-drive]","data-drive")=="on")
    for m in ["off","expired","failed","signin"]:
        drive["mode"]=m; pg.keyboard.press("Escape"); pg.click("button[aria-haspopup=dialog]:has-text(\"on this device\"):visible"); pg.wait_for_timeout(700)
        ok("Drive "+m,pg.get_attribute("[role=dialog] [data-drive]","data-drive")==m,pg.inner_text("[role=dialog] [data-drive]").replace("\n"," / "))
    c.set_offline(True); pg.keyboard.press("Escape"); pg.wait_for_timeout(300); print("   ",pg.inner_text("button[aria-haspopup=dialog]:has-text(\"on this device\"):visible")); pg.click("button[aria-haspopup=dialog]:has-text(\"on this device\"):visible"); pg.wait_for_timeout(500)
    ok("Drive offline",pg.get_attribute("[role=dialog] [data-drive]","data-drive")=="offline"); c.set_offline(False); pg.keyboard.press("Escape")
    # phone full: notes are never lost, audio goes
    pg.evaluate("window.dispatchEvent(new CustomEvent('gloss:storage-full',{detail:'audio'}))"); pg.wait_for_timeout(1500)
    ok("a clip with no room never clears the current book",json.loads(pg.evaluate("localStorage['gloss:audio-size']"))["big"]["clips"]==12)
    pg.evaluate("window.dispatchEvent(new CustomEvent('gloss:storage-full',{detail:'notes'}))"); pg.wait_for_timeout(1500)
    ok("a note with no room does",not json.loads(pg.evaluate("localStorage['gloss:audio-size']")).get("big"))
    pg.goto(B+"/library?drive=denied"); pg.wait_for_selector("[role=dialog] [role=alert]"); ok("back from Google says how it went","wasn't allowed" in pg.inner_text("[role=dialog] [role=alert]"),pg.url)
    print("errors:",errs); b.close()
print("FAILS",fails)
