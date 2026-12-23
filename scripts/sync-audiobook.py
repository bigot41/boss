#!/usr/bin/env python3
"""
Automatically align a local audiobook (.m4b/.mp3/.m4a or folder of chapter files)
to a book in Gloss and upload synced MP3 clips + exact word timestamps to Google Drive.

Usage:
  python scripts/sync-audiobook.py --list
  python scripts/sync-audiobook.py --book "Monte Cristo" --audio "D:\\Audiobooks\\MonteCristo.m4b"
  python scripts/sync-audiobook.py --book "Monte Cristo" --audio "D:\\Audiobooks\\MonteCristo\\" --dry-run
  python scripts/sync-audiobook.py --book "Monte Cristo" --audio "..." --model small.en --limit 50
"""

from __future__ import annotations

import argparse
import bisect
import concurrent.futures
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections import defaultdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
AUDIO_EXTS = {".m4b", ".mp3", ".m4a", ".opus", ".ogg", ".flac", ".wav", ".aac", ".wma"}
CHUNK_SECS = 900  # 15-minute transcription checkpoints for huge single-file audiobooks
DRIVE_API = "https://www.googleapis.com/drive/v3"
DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name"
WORD_PROP = 116
WORD_PROPS_MAX = 24


def natural_key(p: Path) -> list[Any]:
    return [int(x) if x.isdigit() else x.lower() for x in re.split(r"(\d+)", p.name)]


def norm_word(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", s.lower())


def run_node_export(*args: str) -> str:
    cmd = ["node", "--env-file-if-exists=.env.local", str(ROOT / "scripts" / "gloss-export.mjs"), *args]
    res = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, encoding="utf-8")
    if res.returncode != 0:
        raise RuntimeError(res.stderr.strip() or res.stdout.strip() or f"gloss-export failed ({res.returncode})")
    return res.stdout


def discover_audio(path_str: str) -> list[Path]:
    p = Path(path_str).expanduser().resolve()
    if not p.exists():
        raise FileNotFoundError(f"Audio path not found: {p}")
    if p.is_file():
        return [p]
    files = [f for f in p.rglob("*") if f.is_file() and f.suffix.lower() in AUDIO_EXTS]
    files.sort(key=natural_key)
    if not files:
        raise FileNotFoundError(f"No audio files found in {p}")
    return files


def probe_duration(path: Path) -> float:
    cmd = [
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", str(path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0 or not res.stdout.strip():
        raise RuntimeError(f"ffprobe failed on {path}: {res.stderr.strip()}")
    return float(res.stdout.strip())


def build_transcribe_jobs(files: list[Path]) -> list[dict[str, Any]]:
    jobs: list[dict[str, Any]] = []
    global_off = 0.0
    for fi, f in enumerate(files):
        dur = probe_duration(f)
        start = 0.0
        while start < dur - 0.5:
            end = min(dur, start + CHUNK_SECS)
            jobs.append({
                "id": f"f{fi:04d}_{int(start):06d}",
                "file_idx": fi,
                "path": str(f),
                "file_start": start,
                "file_end": end,
                "global_offset": global_off + start,
            })
            start = end
        global_off += dur
    return jobs


def extract_wav_16k(src: str, start: float, end: float, dst: str) -> None:
    cmd = [
        "ffmpeg", "-y", "-v", "error",
        "-ss", f"{start:.3f}", "-to", f"{end:.3f}",
        "-i", src,
        "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", dst,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg decode failed for {src} [{start:.1f}-{end:.1f}]: {res.stderr.strip()}")


def transcribe_all(files: list[Path], cache_dir: Path, model_name: str, device: str) -> list[dict[str, Any]]:
    jobs = build_transcribe_jobs(files)
    chunks_dir = cache_dir / "chunks"
    chunks_dir.mkdir(parents=True, exist_ok=True)

    todo = [j for j in jobs if not (chunks_dir / f"{j['id']}.json").exists()]
    print(f"Audio: {len(files)} file(s), {len(jobs)} chunk(s) ({len(jobs) - len(todo)} cached, {len(todo)} to transcribe)")

    if todo:
        from faster_whisper import WhisperModel

        dev = device
        compute = "int8_float16" if dev == "cuda" else "int8"
        try:
            print(f"Loading faster-whisper '{model_name}' on {dev} ({compute})...")
            model = WhisperModel(model_name, device=dev, compute_type=compute)
        except Exception as e:
            if dev == "cuda":
                print(f"CUDA init failed ({e}); falling back to CPU int8...")
                model = WhisperModel(model_name, device="cpu", compute_type="int8")
            else:
                raise

        with tempfile.TemporaryDirectory(prefix="gloss_ab_") as tmp:
            wav_path = str(Path(tmp) / "chunk.wav")
            t_all = time.time()
            for idx, j in enumerate(todo, 1):
                t0 = time.time()
                extract_wav_16k(j["path"], j["file_start"], j["file_end"], wav_path)
                segs, _ = model.transcribe(
                    wav_path,
                    language="en",
                    beam_size=1,
                    word_timestamps=True,
                    vad_filter=True,
                    condition_on_previous_text=False,
                )
                words: list[dict[str, Any]] = []
                for seg in segs:
                    for w in seg.words or []:
                        nw = norm_word(w.word)
                        if not nw:
                            continue
                        fs = j["file_start"] + float(w.start)
                        fe = j["file_start"] + float(w.end)
                        words.append({
                            "w": nw,
                            "s": round(j["global_offset"] + float(w.start), 3),
                            "e": round(j["global_offset"] + float(w.end), 3),
                            "f": j["file_idx"],
                            "fs": round(fs, 3),
                            "fe": round(fe, 3),
                        })
                out_file = chunks_dir / f"{j['id']}.json"
                out_file.write_text(json.dumps(words), encoding="utf-8")
                dt = time.time() - t0
                span = j["file_end"] - j["file_start"]
                speed = span / max(dt, 0.01)
                eta = ((time.time() - t_all) / idx) * (len(todo) - idx)
                print(f"  [{idx}/{len(todo)}] {j['id']}: {len(words)} words in {dt:.1f}s ({speed:.1f}x RT, ETA {eta/60:.1f}m)")

    all_words: list[dict[str, Any]] = []
    for j in jobs:
        data = json.loads((chunks_dir / f"{j['id']}.json").read_text(encoding="utf-8"))
        all_words.extend(data)
    return all_words


def longest_increasing_anchors(pairs: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """O(K log K) LIS on transcript index, sorted by book index ascending (ties by trans desc)."""
    if not pairs:
        return []
    pairs.sort(key=lambda x: (x[0], -x[1]))
    tails_t: list[int] = []
    tails_idx: list[int] = []
    prev = [-1] * len(pairs)

    for i, (_b, t) in enumerate(pairs):
        pos = bisect.bisect_left(tails_t, t)
        if pos == len(tails_t):
            tails_t.append(t)
            tails_idx.append(i)
        else:
            tails_t[pos] = t
            tails_idx[pos] = i
        if pos > 0:
            prev[i] = tails_idx[pos - 1]

    chain: list[tuple[int, int]] = []
    k = tails_idx[-1]
    while k != -1:
        chain.append(pairs[k])
        k = prev[k]
    chain.reverse()
    return chain


def find_anchors(book_words: list[str], trans_words: list[str], n: int = 4) -> list[tuple[int, int]]:
    book_ngrams: dict[tuple[str, ...], list[int]] = defaultdict(list)
    for i in range(len(book_words) - n + 1):
        ng = tuple(book_words[i : i + n])
        lst = book_ngrams[ng]
        if len(lst) <= 4:
            lst.append(i)

    # Keep rare n-grams (appear <= 3 times in the book) to avoid false matches on common phrases.
    rare = {k: v for k, v in book_ngrams.items() if len(v) <= 3}

    pairs: list[tuple[int, int]] = []
    for j in range(len(trans_words) - n + 1):
        ng = tuple(trans_words[j : j + n])
        hits = rare.get(ng)
        if hits:
            for bi in hits:
                pairs.append((bi, j))

    chain = longest_increasing_anchors(pairs)
    return chain


def word_match(a: str, b: str) -> bool:
    if not a or not b:
        return False
    if a == b:
        return True
    if min(len(a), len(b)) >= 4 and (a.startswith(b) or b.startswith(a)):
        return True
    return False


def align_clip_in_window(
    clip_norms: list[str],
    trans_words: list[str],
    t_lo: int,
    t_hi: int,
) -> list[int | None] | None:
    """Find best monotonic alignment of clip_norms inside trans_words[t_lo:t_hi]."""
    m = len(clip_norms)
    if m == 0 or t_hi <= t_lo:
        return None

    # Locate candidate start positions in [t_lo, t_hi) where early clip words match.
    cands: list[int] = []
    first_probe = [w for w in clip_norms[: min(6, m)] if w]
    if not first_probe:
        return None
    w0 = first_probe[0]
    w1 = first_probe[1] if len(first_probe) > 1 else None
    for t in range(t_lo, t_hi):
        if word_match(w0, trans_words[t]):
            if w1 is None or any(word_match(w1, trans_words[k]) for k in range(t + 1, min(t_hi, t + 5))):
                cands.append(t)
    if not cands:
        # Fallback: try matching from any of the first 4 words.
        for off in range(1, min(4, m)):
            wo = clip_norms[off]
            if not wo:
                continue
            for t in range(t_lo, t_hi):
                if word_match(wo, trans_words[t]):
                    cands.append(max(t_lo, t - off))
            if cands:
                break
    if not cands:
        return None

    best_map: list[int | None] | None = None
    best_hits = 0

    for start_t in cands[:25]:
        ptr = start_t
        hits = 0
        miss = 0
        mapped: list[int | None] = []
        for w in clip_norms:
            if not w:
                mapped.append(None)
                continue
            look = 18 if miss >= 3 else 7
            found = -1
            for j in range(ptr, min(t_hi, ptr + look)):
                if word_match(w, trans_words[j]):
                    found = j
                    break
            if found >= 0:
                mapped.append(found)
                ptr = found + 1
                hits += 1
                miss = 0
            else:
                mapped.append(None)
                miss += 1
        if hits > best_hits:
            best_hits = hits
            best_map = mapped
            if hits >= m * 0.92:
                break

    if best_map is None:
        return None
    min_ratio = 0.75 if m <= 4 else 0.58
    if best_hits < m * min_ratio:
        return None
    return best_map


def align_book(manifest: dict[str, Any], transcript: list[dict[str, Any]]) -> list[dict[str, Any]]:
    clips = manifest["clips"]
    book_words: list[str] = []
    clip_ranges: list[tuple[int, int]] = []
    for c in clips:
        s = len(book_words)
        for tok in c["tokens"]:
            book_words.append(norm_word(tok))
        clip_ranges.append((s, len(book_words)))

    trans_words = [w["w"] for w in transcript]
    print(f"Aligning {len(clips)} clips ({len(book_words)} words) against {len(trans_words)} transcribed words...")

    anchors = find_anchors(book_words, trans_words, n=4)
    if len(anchors) < 5:
        anchors = find_anchors(book_words, trans_words, n=3)
    print(f"Found {len(anchors)} monotonic anchor points across the book.")

    if not anchors:
        return []

    anchor_b = [a[0] for a in anchors]
    aligned: list[dict[str, Any]] = []
    cursor_t = max(0, anchors[0][1] - 30)

    for ci, c in enumerate(clips):
        b_start, b_end = clip_ranges[ci]
        # Bracket with nearest anchors around [b_start, b_end]
        pos = bisect.bisect_right(anchor_b, b_start)
        if pos > 0:
            ab_lo, at_lo = anchors[pos - 1]
            t_lo = max(cursor_t - 5, at_lo - 20)
            # If cursor jumped way behind the anchor, snap forward near anchor
            if at_lo > cursor_t + 250 and (b_start - ab_lo) < 300:
                t_lo = max(0, at_lo - 20)
        else:
            t_lo = max(0, anchors[0][1] - (anchors[0][0] - b_start) * 2 - 60)

        if pos < len(anchors):
            ab_hi, at_hi = anchors[pos]
            est_len = (b_end - b_start) * 2 + 120
            t_hi = min(len(trans_words), max(at_hi + 40, t_lo + est_len))
            # Cap overly wide gaps
            if t_hi - t_lo > 2500:
                t_hi = min(len(trans_words), t_lo + max(600, (b_end - b_start) * 3))
        else:
            t_hi = min(len(trans_words), t_lo + max(600, (b_end - b_start) * 3))

        clip_norms = book_words[b_start:b_end]
        mapped = align_clip_in_window(clip_norms, trans_words, t_lo, t_hi)
        if not mapped:
            continue

        matched_idxs = [m for m in mapped if m is not None]
        first_t = transcript[matched_idxs[0]]
        last_t = transcript[matched_idxs[-1]]
        span = last_t["e"] - first_t["s"]
        if span < 0.15 or span > max(180.0, len(clip_norms) * 2.5):
            continue

        # Build interpolated word start times (in seconds, global timeline)
        raw_starts: list[float | None] = [transcript[m]["s"] if m is not None else None for m in mapped]
        starts: list[float] = []
        prev_i = -1
        for i, g in enumerate(raw_starts):
            if g is not None:
                starts.append(g)
                prev_i = i
                continue
            nxt = i + 1
            while nxt < len(raw_starts) and raw_starts[nxt] is None:
                nxt += 1
            a = raw_starts[prev_i] if prev_i >= 0 else None
            b = raw_starts[nxt] if nxt < len(raw_starts) else None
            if a is not None and b is not None:
                starts.append(a + ((b - a) * (i - prev_i)) / (nxt - prev_i))
            elif a is not None:
                starts.append(a + 0.22 * (i - prev_i))
            else:
                starts.append(max(0.0, (b or 0.0) - 0.22 * (nxt - i)))

        for i in range(1, len(starts)):
            if starts[i] < starts[i - 1]:
                starts[i] = starts[i - 1]

        pad_start = max(0.0, first_t["fs"] - 0.08)
        global_clip_start = first_t["s"] - (first_t["fs"] - pad_start)
        rel_hundredths = [max(0, int(round((st - global_clip_start) * 100))) for st in starts]

        aligned.append({
            "index": c["index"],
            "key": c["key"],
            "file_start_idx": first_t["f"],
            "file_end_idx": last_t["f"],
            "fs": round(pad_start, 3),
            "fe": round(last_t["fe"] + 0.12, 3),
            "duration": round(span + 0.20, 2),
            "words": rel_hundredths,
        })
        cursor_t = matched_idxs[-1] + 1

    pct = (len(aligned) / max(1, len(clips))) * 100
    print(f"Aligned {len(aligned)} / {len(clips)} passages ({pct:.1f}%).")
    return aligned


def pack_words(words: list[int]) -> dict[str, str]:
    out: dict[str, str] = {}
    cur = ""
    n = 0
    for w in words:
        s = str(int(round(w)))
        if cur and len(cur) + 1 + len(s) > WORD_PROP:
            out[f"w{n}"] = cur
            n += 1
            cur = s
        else:
            cur = f"{cur},{s}" if cur else s
    if cur:
        out[f"w{n}"] = cur
        n += 1
    return {} if n > WORD_PROPS_MAX else out


def slice_mp3(files: list[Path], item: dict[str, Any]) -> bytes:
    f0 = item["file_start_idx"]
    f1 = item["file_end_idx"]
    if f0 == f1:
        cmd = [
            "ffmpeg", "-v", "error",
            "-ss", f"{item['fs']:.3f}", "-to", f"{item['fe']:.3f}",
            "-i", str(files[f0]),
            "-vn", "-ac", "1", "-ar", "24000", "-b:a", "48k", "-f", "mp3", "pipe:1",
        ]
    else:
        # Rare case: passage straddles two chapter files; concat tail of f0 + head of f1.
        cmd = [
            "ffmpeg", "-v", "error",
            "-ss", f"{item['fs']:.3f}", "-i", str(files[f0]),
            "-to", f"{item['fe']:.3f}", "-i", str(files[f1]),
            "-filter_complex", "[0:a][1:a]concat=n=2:v=0:a=1[a]",
            "-map", "[a]", "-ac", "1", "-ar", "24000", "-b:a", "48k", "-f", "mp3", "pipe:1",
        ]
    res = subprocess.run(cmd, capture_output=True)
    if res.returncode != 0 or len(res.stdout) < 500:
        raise RuntimeError(f"ffmpeg slice failed for clip {item['index']}: {res.stderr.decode('utf-8', 'ignore')}")
    return res.stdout


class DriveClient:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.token = ""
        self.folder = ""
        self.expires_at = 0.0
        self.refresh()

    def refresh(self) -> None:
        with self._lock:
            if time.time() < self.expires_at:
                return
            info = json.loads(run_node_export("--token"))
            self.token = info["token"]
            self.folder = info["folder"]
            self.expires_at = time.time() + max(300, int(info.get("expiresIn", 3600)) - 300)

    def _headers(self) -> dict[str, str]:
        if time.time() >= self.expires_at:
            self.refresh()
        return {"Authorization": f"Bearer {self.token}"}

    def existing_keys(self, book_id: str) -> set[str]:
        keys: set[str] = set()
        esc = book_id.replace("\\", "\\\\").replace("'", "\\'")
        q = f"'{self.folder}' in parents and trashed = false and appProperties has {{ key='book' and value='{esc}' }}"
        page = None
        while True:
            params = {
                "q": q,
                "fields": "nextPageToken,files(name)",
                "pageSize": "1000",
            }
            if page:
                params["pageToken"] = page
            url = f"{DRIVE_API}/files?{urllib.parse.urlencode(params)}"
            req = urllib.request.Request(url, headers=self._headers())
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            for f in data.get("files", []):
                name = f.get("name", "")
                if name.endswith(".audio"):
                    keys.add(name[:-6])
            page = data.get("nextPageToken")
            if not page:
                break
        return keys

    def upload_clip(self, key: str, book_id: str, mp3: bytes, words: list[int]) -> str:
        meta = {
            "name": f"{key}.audio",
            "parents": [self.folder],
            "appProperties": {"book": book_id, **pack_words(words)},
            "mimeType": "audio/mpeg",
        }
        boundary = f"gloss{uuid.uuid4().hex}"
        body = (
            f"--{boundary}\r\n"
            f"Content-Type: application/json; charset=UTF-8\r\n\r\n"
            f"{json.dumps(meta)}\r\n"
            f"--{boundary}\r\n"
            f"Content-Type: audio/mpeg\r\n\r\n"
        ).encode("utf-8") + mp3 + f"\r\n--{boundary}--".encode("utf-8")

        for attempt in range(3):
            headers = {
                **self._headers(),
                "Content-Type": f"multipart/related; boundary={boundary}",
                "Content-Length": str(len(body)),
            }
            req = urllib.request.Request(DRIVE_UPLOAD, data=body, headers=headers, method="POST")
            try:
                with urllib.request.urlopen(req, timeout=60) as resp:
                    j = json.loads(resp.read().decode("utf-8"))
                    return j["id"]
            except urllib.error.HTTPError as e:
                if e.code == 401 and attempt == 0:
                    self.expires_at = 0
                    self.refresh()
                    continue
                if e.code in (429, 500, 502, 503, 504) and attempt < 2:
                    time.sleep(2 * (attempt + 1))
                    continue
                raise
        raise RuntimeError(f"Failed to upload {key}")


def main() -> None:
    ap = argparse.ArgumentParser(description="Align a local audiobook to a Gloss book and sync clips to Google Drive.")
    ap.add_argument("--list", action="store_true", help="List books in your Gloss library.")
    ap.add_argument("--book", help="Book title (partial match) or book ID in Gloss.")
    ap.add_argument("--audio", help="Path to audiobook file (.m4b/.mp3/.m4a) or folder of chapter files.")
    ap.add_argument("--model", default="base.en", help="Whisper model (default: base.en; try small.en for tough accents).")
    ap.add_argument("--device", default="cuda", choices=["cuda", "cpu"], help="Transcription device (default: cuda).")
    ap.add_argument("--workers", type=int, default=4, help="Parallel Drive upload workers (default: 4).")
    ap.add_argument("--start", type=int, default=0, help="Start uploading from aligned clip index N.")
    ap.add_argument("--limit", type=int, default=0, help="Upload at most N clips (useful for a quick test).")
    ap.add_argument("--dry-run", action="store_true", help="Transcribe and align only; do not upload to Drive.")
    ap.add_argument("--realign", action="store_true", help="Force re-running alignment (keeps cached transcription).")
    args = ap.parse_args()

    if args.list:
        print(run_node_export("--list"), end="")
        return

    if not args.book or not args.audio:
        ap.error("--book and --audio are required (or pass --list).")

    files = discover_audio(args.audio)

    # 1. Export book manifest from Gloss
    with tempfile.NamedTemporaryFile(suffix=".json", delete=False) as tf:
        tmp_manifest = Path(tf.name)
    try:
        run_node_export("--book", args.book, "--out", str(tmp_manifest))
        manifest = json.loads(tmp_manifest.read_text(encoding="utf-8"))
    finally:
        tmp_manifest.unlink(missing_ok=True)

    book_id = manifest["bookId"]
    cache_dir = ROOT / ".audiobook-cache" / book_id
    cache_dir.mkdir(parents=True, exist_ok=True)
    (cache_dir / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    print(f"Book: {manifest['title']} ({manifest['clipCount']} clips, {manifest['wordCount']} words)")

    # 2. Transcribe (resumable per 15m chunk)
    transcript = transcribe_all(files, cache_dir, args.model, args.device)

    # 3. Align
    align_path = cache_dir / "aligned.json"
    if align_path.exists() and not args.realign:
        aligned = json.loads(align_path.read_text(encoding="utf-8"))
        print(f"Loaded cached alignment ({len(aligned)} / {manifest['clipCount']} clips). Pass --realign to recompute.")
    else:
        aligned = align_book(manifest, transcript)
        align_path.write_text(json.dumps(aligned), encoding="utf-8")

    if args.dry_run:
        print("Dry run complete. Sample aligned clips:")
        for item in aligned[:5]:
            print(f"  clip #{item['index']}: file {item['file_start_idx']} [{item['fs']}s - {item['fe']}s] ({len(item['words'])} words)")
        return

    # 4. Upload to Google Drive (resumable)
    drive = DriveClient()
    have = drive.existing_keys(book_id)
    subset = aligned[args.start : (args.start + args.limit) if args.limit else None]
    todo = [it for it in subset if it["key"] not in have]
    print(f"Drive: {len(subset) - len(todo)} already uploaded, {len(todo)} to slice & upload.")
    if not todo:
        print("All aligned clips are already in Google Drive! Open Gloss and pick 'My audiobook' in the voice menu.")
        return

    done_count = 0
    err_count = 0
    t0 = time.time()

    def process_one(item: dict[str, Any]) -> None:
        mp3 = slice_mp3(files, item)
        drive.upload_clip(item["key"], book_id, mp3, item["words"])

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futs = {pool.submit(process_one, it): it for it in todo}
        for fut in concurrent.futures.as_completed(futs):
            it = futs[fut]
            try:
                fut.result()
                done_count += 1
            except Exception as e:
                err_count += 1
                print(f"  ERROR clip #{it['index']}: {e}", file=sys.stderr)
            if (done_count + err_count) % 25 == 0 or (done_count + err_count) == len(todo):
                dt = time.time() - t0
                rate = (done_count + err_count) / max(dt, 0.1)
                rem = (len(todo) - done_count - err_count) / max(rate, 0.01)
                print(f"  Uploaded {done_count}/{len(todo)} (errors: {err_count}, {rate:.1f} clips/s, ETA {rem/60:.1f}m)")

    print(f"Done! {done_count} clips synced to Google Drive. In Gloss, open '{manifest['title']}' and pick 'My audiobook' in the voice menu.")


if __name__ == "__main__":
    main()
