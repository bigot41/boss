"""CONNECT proxy that mimics a weak phone signal: 300 ms each way, about 60 KB/s down. Also slows service worker requests."""
import asyncio, threading
DELAY, RATE = 0.3, 60_000
class Bucket:
    def __init__(s): s.t = 0
    async def take(s, n):
        now = asyncio.get_running_loop().time(); s.t = max(s.t, now) + n / RATE; await asyncio.sleep(max(0, s.t - now))
async def pipe(r, w, b):
    q = asyncio.Queue(); loop = asyncio.get_running_loop()
    async def rd():
        try:
            while d := await r.read(8192): await q.put((loop.time() + DELAY, d))
        except Exception: pass
        await q.put((0, None))
    t = asyncio.create_task(rd())
    try:
        while True:
            at, d = await q.get()
            if d is None: break
            await asyncio.sleep(max(0, at - loop.time()))
            if b: await b.take(len(d))
            w.write(d); await w.drain()
    except Exception: pass
    finally:
        t.cancel(); w.close()
def start(port=8899):
    async def main():
        b = Bucket()
        async def on(r, w):
            try:
                line = (await r.readline()).decode().split()
                while (await r.readline()) not in (b"\r\n", b""): pass
                host, p = line[1].rsplit(":", 1)
                r2, w2 = await asyncio.open_connection(host, int(p))
                w.write(b"HTTP/1.1 200 OK\r\n\r\n"); await w.drain()
                await asyncio.gather(pipe(r, w2, None), pipe(r2, w, b))
            except Exception: w.close()
        async with await asyncio.start_server(on, "127.0.0.1", port) as s: await s.serve_forever()
    threading.Thread(target=lambda: asyncio.run(main()), daemon=True).start()
