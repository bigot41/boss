"""Pictures of every screen with real-looking books. python docs/look.py [day|night] [out folder]"""
import re,sys,pathlib
from playwright.sync_api import sync_playwright
theme={"day":"paper","night":"night"}.get(sys.argv[1] if len(sys.argv)>1 else "day","paper"); out=pathlib.Path(sys.argv[2] if len(sys.argv)>2 else "docs/shots"); out.mkdir(parents=True,exist_ok=True)
B="http://localhost:3100"
seed=re.search(r'(SEED\w*)\s*=\s*r?"""(.*?)"""',pathlib.Path(__file__).with_name("speed.py").read_text(encoding="utf8"),re.S).group(2)
BOOKS=[("The Count of Monte Cristo","Alexandre Dumas","walden-reading"),("Walden","Henry David Thoreau","on-a-piece-of-chalk"),("Politics and the English Language","George Orwell","orwell-politics"),("Never Split the Difference: Negotiating as if Your Life Depended on It","Chris Voss","pg-dont-scale"),("Meditations","Marcus Aurelius","dfw-water"),("The Bitter Lesson","Rich Sutton","sutton-bitter"),("Antifragile","Nassim Nicholas Taleb","urban-tail"),("How to Do Great Work","Paul Graham","pg-great-work"),("Software 2.0","Andrej Karpathy","karpathy-sw2"),("Garman and Worse","Alexander L. Kielland","gabriel-worse"),("1,000 True Fans","Kevin Kelly","kelly-fans"),("You and Your Research","Richard Hamming","hamming-research")]
seed=seed.replace("i < 60","i < 24").replace("15000 : 400","1500 : 200")
fix="""(B)=>{const s=JSON.parse(localStorage['gloss:v1']);s.library.forEach((x,i)=>{const b=B[i%%B.length];x.title=b[0];x.author=b[1];if(i<20)x.cover='/library/covers/'+b[2]+'.webp'});localStorage['gloss:v1']=JSON.stringify(s);const t=JSON.parse(localStorage['gloss:settings']);t.theme='%s';localStorage['gloss:settings']=JSON.stringify(t)}"""%theme
with sync_playwright() as p:
    b=p.chromium.launch()
    for name,vp in (("phone",dict(viewport={"width":390,"height":844},has_touch=True,is_mobile=True,device_scale_factor=2)),("desk",dict(viewport={"width":1360,"height":850}))):
        c=b.new_context(**vp); pg=c.new_page(); errs=[]; pg.on("pageerror",lambda e:errs.append(str(e)[:200]))
        pg.goto(B+"/"); pg.wait_for_timeout(1200); pg.evaluate(f"localStorage['gloss:settings']='{{\"theme\":\"{theme}\"}}'"); pg.reload(); pg.wait_for_timeout(1200); pg.screenshot(path=out/f"{name}-first.png")
        pg.evaluate(seed); pg.evaluate(fix,BOOKS)
        for path,n in (("/","home"),("/library","library"),("/listen","listen"),("/read/bk1","reader")):
            pg.goto(B+path); pg.wait_for_timeout(1800); pg.screenshot(path=out/f"{name}-{n}.png")
        pg.goto(B+"/library"); pg.wait_for_timeout(1200); pg.click("[data-book]:visible"); pg.wait_for_timeout(1500); pg.screenshot(path=out/f"{name}-book.png")
        pg.goto(B+"/read/bk1?listen=start"); pg.wait_for_timeout(2500); pg.screenshot(path=out/f"{name}-player.png")
        pg.goto(B+"/library"); pg.wait_for_timeout(1000); pg.click(".lib-switch button:nth-of-type(2)"); pg.wait_for_timeout(1200); pg.screenshot(path=out/f"{name}-topics.png")
        print(name,"errors:",errs); c.close()
    b.close()
from PIL import Image
N=('first','home','library','player','reader','book','topics')
s=Image.new('RGB',(2790,844),'#888')
for i,n in enumerate(N): s.paste(Image.open(out/f'phone-{n}.png').convert('RGB').resize((390,844)),(i*400,0))
s.save(out/'phones.png')
s=Image.new('RGB',(1650,2080),'#888')
for i,n in enumerate(N): s.paste(Image.open(out/f'desk-{n}.png').convert('RGB').resize((820,512)),((i%2)*830,(i//2)*522))
s.save(out/'desks.png')
