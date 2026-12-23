import re,pathlib
from playwright.sync_api import sync_playwright
src=pathlib.Path("speed.py").read_text(encoding="utf8"); seed=re.search(r'SEED = """(.*?)"""',src,re.S).group(1)
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={"width":390,"height":844},has_touch=True,is_mobile=True); pg=c.new_page()
    pg.goto("http://localhost:3100/library"); pg.wait_for_timeout(1500); pg.evaluate(seed); pg.reload(); pg.wait_for_selector('[data-book]:visible'); pg.wait_for_timeout(2500)
    f="()=>({y:scrollY,h:document.documentElement.scrollHeight,books:[...document.querySelectorAll('[data-book]')].filter(x=>x.getClientRects().length).map(x=>x.dataset.book),links:[...document.querySelectorAll('a[href^=\"/read/\"]')].filter(x=>x.getClientRects().length).map(x=>x.getAttribute('href'))})"
    print(pg.evaluate(f)); pg.screenshot(path="../.next/peek.png")
    for i in range(12): pg.mouse.wheel(0,1500); pg.wait_for_timeout(150)
    r=pg.evaluate(f); print(r['y'],r['h'],len(r['books']),len(r['links']))
    print(pg.evaluate("JSON.stringify({old:!!localStorage['gloss:v1'],shelf:JSON.parse(localStorage['gloss:shelf']||'{}')}).slice(0,300)"))
    b.close()
