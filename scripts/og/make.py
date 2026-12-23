"""Draws public/og.jpg, app/apple-icon.png and app/favicon.ico. Needs the app running on :3100 for its fonts."""
import io, pathlib
from PIL import Image
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parents[2]
card = (root / "scripts/og/card.html").read_text(encoding="utf8")
svg = (root / "app/icon.svg").read_text(encoding="utf8")
fonts = (root / "app/fonts.css").read_text(encoding="utf8").replace("url(\"/", "url(\"http://localhost:3100/")
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1200, "height": 630}, device_scale_factor=2)
    pg.goto("http://localhost:3100/privacy")
    pg.set_content(card.replace("<style>", "<style>" + fonts, 1))
    pg.evaluate("document.fonts.load('800 100px Archivo').then(() => document.fonts.ready)")
    pg.wait_for_timeout(500)
    im = Image.open(io.BytesIO(pg.screenshot())).convert("RGB").resize((1200, 630), Image.LANCZOS)
    im.save(root / "public/og.jpg", quality=88)
    pg.set_viewport_size({"width": 512, "height": 512})
    # The phone rounds the corners itself, so the square goes to the edge.
    pg.set_content(f"<style>*{{margin:0}}svg{{display:block;width:512px;height:512px}}</style>{svg.replace('rx=' + chr(34) + '7' + chr(34), '')}")
    icon = Image.open(io.BytesIO(pg.screenshot())).convert("RGBA")
    icon.convert("RGB").resize((180, 180), Image.LANCZOS).save(root / "app/apple-icon.png")
    icon.resize((256, 256), Image.LANCZOS).save(root / "app/favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])
    b.close()
