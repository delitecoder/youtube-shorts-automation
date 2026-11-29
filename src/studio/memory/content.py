"""Content memory + originality checks (rules.md §1.4, §3.3).

Stored per submitted video in the ContentMemory tab: title, hook, script and per-scene MinHash signatures,
scene-signature sequence, custom animation code signatures, music track, thumbnail style.
check() compares a new storyboard against memory and returns findings:
- block:  near-copied script (Jaccard >= 0.6), identical hook, near-copied custom animation code (>= 0.6),
          a reused run of >= 3 identical scene signatures;
- review: similar hook (>= 0.5), similar scene text, same music bed as one of the last 3 videos.
Teaching the same concept differently is NOT blocked: only near-verbatim reuse is.
Tamil localisations reuse their English video's scenes by design and are exempt.
"""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

from studio.core.state import iso, utcnow

NPERM = 64
_P = (1 << 61) - 1
_SEEDS = [(int(hashlib.sha256(f"a{i}".encode()).hexdigest()[:15], 16) | 1,
           int(hashlib.sha256(f"b{i}".encode()).hexdigest()[:15], 16)) for i in range(NPERM)]


def shingles(text: str, k: int = 5, code: bool = False) -> set[int]:
    if code:
        toks = re.findall(r"[A-Za-z_]+|[{}();=<>+*/-]", re.sub(r"#[0-9a-fA-F]{3,8}|\d+(\.\d+)?", "N", text))
    else:
        toks = re.findall(r"[a-z0-9]+", text.lower())
    if len(toks) < k:
        toks = toks + [""] * (k - len(toks))
    return {int(hashlib.blake2b(" ".join(toks[i:i + k]).encode(), digest_size=8).hexdigest(), 16)
            for i in range(len(toks) - k + 1)}


def minhash(sh: set[int]) -> list[int]:
    if not sh:
        return [0] * NPERM
    return [min((a * x + b) % _P for x in sh) for a, b in _SEEDS]


def similarity(a: list[int], b: list[int]) -> float:
    if not a or not b or not any(a) or not any(b):
        return 0.0
    return sum(x == y for x, y in zip(a, b)) / NPERM


def _enc(sig: list[int]) -> str:
    return ",".join(format(x, "x") for x in sig)


def _dec(s: str) -> list[int]:
    return [int(x, 16) for x in s.split(",")] if s else []


def scene_signature(scene: dict) -> str:
    v = scene.get("visual", {}) or {}
    keys = ("type", "template", "location", "camera", "layout", "kind", "chart")
    sig = {k: v.get(k) for k in keys if v.get(k)}
    if v.get("type") == "story":
        sig["cast"] = sorted(c.get("id", "") for c in v.get("cast", []))
        sig["actions"] = sorted({a.get("pose", "") for c in v.get("cast", []) for a in (c.get("actions") or [])})
    if v.get("type") == "custom":
        sig["code"] = v.get("code")
    return hashlib.sha1(json.dumps(sig, sort_keys=True).encode()).hexdigest()[:12]


def _script(sb: dict) -> str:
    return " ".join(s.get("narration", "") for s in sb.get("scenes", []) if not s.get("outro"))


def _hook(sb: dict) -> str:
    hooks = sb.get("hooks") or []
    i = sb.get("chosen_hook", 0)
    return hooks[i] if isinstance(i, int) and 0 <= i < len(hooks) else (sb.get("scenes") or [{}])[0].get("narration", "")


def _code_sigs(scenes_dir: Path | None) -> dict[str, list[int]]:
    if not scenes_dir or not scenes_dir.exists():
        return {}
    by_scene: dict[str, str] = {}
    for p in sorted(scenes_dir.glob("*.*")):
        if p.suffix in (".html", ".js"):
            by_scene[p.stem] = by_scene.get(p.stem, "") + p.read_text(errors="ignore")
    return {k: minhash(shingles(v, code=True)) for k, v in by_scene.items()}


def record(store, video_id: str, sb: dict, scenes_dir: Path | None = None, music: str = "",
           thumbnail_style: str = "") -> int:
    """Append this video's memory rows. Returns rows written."""
    now = iso(utcnow())
    rows = [("title", (sb.get("titles") or [""])[sb.get("chosen_title", 0) if isinstance(sb.get("chosen_title"), int) else 0],
             ""),
            ("hook", _hook(sb), _enc(minhash(shingles(_hook(sb), k=3)))),
            ("script", _script(sb)[:500], _enc(minhash(shingles(_script(sb))))),
            ("scene_sequence", "", "|".join(scene_signature(s) for s in sb.get("scenes", []) if not s.get("outro"))),
            ("music", music, ""), ("thumbnail_style", thumbnail_style, "")]
    rows += [(f"code:{k}", "", _enc(v)) for k, v in _code_sigs(scenes_dir).items()]
    for kind, text, fp in rows:
        store.append("ContentMemory", {"recorded_at": now, "video_id": video_id, "kind": kind.split(":")[0],
                                       "key": kind, "fingerprint": fp, "text": str(text)[:500]})
    return len(rows)


def _longest_common_run(a: list[str], b: list[str]) -> int:
    best = 0
    for i in range(len(a)):
        for j in range(len(b)):
            k = 0
            while i + k < len(a) and j + k < len(b) and a[i + k] == b[j + k]:
                k += 1
            best = max(best, k)
    return best


def check(store, sb: dict, scenes_dir: Path | None = None, music: str = "", exclude_video: str = "") -> dict:
    if sb.get("language", "en") != "en" or str(sb.get("source_video_id", "")):
        return {"block": [], "review": [], "exempt": "localisation reuses its English scenes"}
    mem = [r for r in store.rows("ContentMemory") if r.get("video_id") != exclude_video]
    block, review = [], []
    hook, script = _hook(sb), _script(sb)
    hook_sig, script_sig = minhash(shingles(hook, k=3)), minhash(shingles(script))
    seq = [scene_signature(s) for s in sb.get("scenes", []) if not s.get("outro")]
    codes = _code_sigs(scenes_dir)
    recent_music = [r["text"] for r in mem if r.get("kind") == "music" and r.get("text")][-3:]
    for r in mem:
        vid, kind = r.get("video_id"), r.get("kind")
        if kind == "hook":
            if r.get("text", "").strip().lower() == hook.strip().lower() and hook.strip():
                block.append(f"identical hook to {vid}")
            elif (s := similarity(hook_sig, _dec(r.get("fingerprint", "")))) >= 0.5:
                review.append(f"hook {s:.0%} similar to {vid}: {r.get('text', '')[:60]!r}")
        elif kind == "script" and (s := similarity(script_sig, _dec(r.get("fingerprint", "")))) >= 0.6:
            block.append(f"script {s:.0%} similar to {vid} (near-verbatim reuse)")
        elif kind == "scene_sequence" and r.get("fingerprint"):
            run = _longest_common_run(seq, r["fingerprint"].split("|"))
            if run >= 3:
                block.append(f"reuses a run of {run} identical scene layouts from {vid}")
        elif kind == "code":
            for name, sig in codes.items():
                if (s := similarity(sig, _dec(r.get("fingerprint", "")))) >= 0.6:
                    block.append(f"custom scene {name} is a {s:.0%} near-copy of {vid}/{r['key'].split(':', 1)[-1]}")
    if music and music in recent_music:
        review.append(f"music bed {music!r} was used in one of the last 3 videos")
    return {"block": sorted(set(block)), "review": sorted(set(review))}


# ---------------------------------------------------------------- visual memory (owner 2026-11-29)
# "the same images show up again": every video must LOOK new. Sampled frames of each submitted video are
# stored as 64-bit difference hashes of the content area (brand header and caption band cropped away).
FRAME_SAMPLES = 24
FRAME_MAX_HAMMING = 20         # <= 20 of 256 bits differ (same picture re-encoded: ~4; different: 60+)
FRAME_MAX_COLOUR = 8.0         # mean |RGB| difference of the 4x4 colour signature
FRAME_BLOCK_SHARE = 0.0        # owner 2026-11-29: NO frame or image may repeat an earlier video
MIN_DETAIL_STD = 8.0           # near-blank frames (fades, solid backgrounds) carry no picture: skipped


def dhash(img, n: int = 16) -> int:
    """Difference hash of a PIL image: n x n bits (grayscale (n+1) x n, left/right gradient signs)."""
    import numpy as np
    g = np.asarray(img.convert("L").resize((n + 1, n)), dtype=np.int16)
    bits = (g[:, 1:] > g[:, :-1]).flatten()
    return int("".join("1" if x else "0" for x in bits), 2)


def hamming(a: int, b: int) -> int:
    return bin(a ^ b).count("1")


def fingerprint(img) -> str:
    """'<256-bit dHash hex>.<4x4 RGB means hex>': structure AND colour must agree for 'the same picture'
    (a 64-bit grayscale hash alone confused different dark frames with text in the same corner)."""
    import numpy as np
    col = np.asarray(img.convert("RGB").resize((4, 4)), dtype=np.uint8).flatten()
    return f"{dhash(img):064x}." + bytes(col.tolist()).hex()


def same_picture(a: str, b: str) -> bool:
    """True when two fingerprints show the same picture (re-encodes and small edits still match)."""
    if "." not in a or "." not in b:                       # legacy 64-bit entries: only compare like with like
        return "." not in a and "." not in b and hamming(int(a, 16), int(b, 16)) <= 6
    (ha, ca), (hb, cb) = a.split(".", 1), b.split(".", 1)
    if hamming(int(ha, 16), int(hb, 16)) > FRAME_MAX_HAMMING:
        return False
    xa, xb = bytes.fromhex(ca), bytes.fromhex(cb)
    return sum(abs(x - y) for x, y in zip(xa, xb)) / max(1, len(xa)) <= FRAME_MAX_COLOUR


def content_crop(img):
    """Drop the shared brand header (top 12 %) and caption/UI band (bottom 35 %) of a vertical frame;
    for landscape frames drop the top 10 % and bottom 15 %."""
    w, h = img.size
    top, bottom = (0.12, 0.65) if h > w else (0.10, 0.85)
    return img.crop((0, int(h * top), w, int(h * bottom)))


def frame_hashes(mp4: Path, n: int = FRAME_SAMPLES) -> list[str]:
    """Sample n frames evenly (skipping the first/last 5 %: shared intro/outro card) and hash them."""
    import subprocess
    import tempfile
    from PIL import Image
    from studio.video.media_probe import probe
    dur = float(getattr(probe(mp4), "duration", 0) or 0)
    if dur <= 0:
        return []
    out = []
    with tempfile.TemporaryDirectory() as td:
        for i in range(n):
            t = dur * (0.05 + 0.85 * i / max(1, n - 1))
            png = Path(td) / f"f{i}.png"
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", str(mp4), "-frames:v", "1",
                            "-vf", "scale=270:-2", str(png)], check=False)
            if png.exists():
                img = content_crop(Image.open(png))
                if _detail(img) >= MIN_DETAIL_STD:
                    out.append(fingerprint(img))
    return out


def _detail(img) -> float:
    import numpy as np
    return float(np.asarray(img.convert("L").resize((64, 64)), dtype=np.float32).std())


def image_hashes(paths: list[Path]) -> list[str]:
    from PIL import Image
    return [fingerprint(Image.open(p)) for p in paths if Path(p).exists()]


def record_visuals(store, video_id: str, frames: list[str], thumb: list[str] | None = None,
                   images: list[str] | None = None) -> int:
    now = iso(utcnow())
    rows = [("frames", ",".join(frames))]
    if images:
        rows.append(("images", ",".join(images)))
    if thumb:
        rows.append(("thumbnail", ",".join(thumb)))
    for kind, fp in rows:
        store.append("ContentMemory", {"recorded_at": now, "video_id": video_id, "kind": kind, "key": kind,
                                       "fingerprint": fp, "text": f"{len(fp.split(','))} hashes"})
    return len(rows)


def check_visuals(store, frames: list[str], thumb: list[str] | None = None, exclude_video: str = "",
                  language: str = "en", images: list[str] | None = None) -> dict:
    """Compare a render's frames (and thumbnail) with every earlier video. Tamil versions of the same video
    reuse its picture by design: exempt (they are submitted under their own id, never as the English one)."""
    if language != "en":
        return {"block": [], "review": [], "most_similar": None, "exempt": "localisation"}
    base = exclude_video.rsplit("-", 1)[0] if exclude_video else ""
    sibling = {f"{base}-{n:03d}" for n in range(51, 100)} | {f"{base}-{n:03d}" for n in range(151, 200)}
    block, review, best = [], [], (0.0, None)
    imgs = images or []
    for i, a in enumerate(imgs):                    # the same picture twice inside this video
        if any(same_picture(a, b) for b in imgs[i + 1:]):
            block.append("the same image is used twice in this video")
            break
    for r in store.rows("ContentMemory"):
        vid, kind = r.get("video_id"), r.get("kind")
        if vid == exclude_video or vid in sibling or kind not in ("frames", "thumbnail", "images") \
                or not r.get("fingerprint"):
            continue
        old = [x for x in r["fingerprint"].split(",") if x]
        mine = frames if kind == "frames" else (thumb or []) if kind == "thumbnail" else (images or [])
        if not mine or not old:
            continue
        hits = sum(1 for h in mine if any(same_picture(h, o) for o in old))
        share = hits / len(mine)
        if kind == "frames":
            best = max(best, (share, vid), key=lambda x: x[0])
            if share > FRAME_BLOCK_SHARE:
                block.append(f"{share:.0%} of the frames repeat {vid} (same pictures; make new visuals)")
            elif hits:
                review.append(f"{hits} frame(s) look like {vid}")
        elif hits:
            block.append(f"{'thumbnail' if kind == 'thumbnail' else 'image'} repeats {vid}")
    return {"block": sorted(set(block)), "review": sorted(set(review)),
            "most_similar": {"video_id": best[1], "share": round(best[0], 2)} if best[1] else None}


# ---------------------------------------------------------------- reference videos (owner 2026-11-29)
# "don't use the same reference for the next video": every reference watched for a video is remembered.
def reference_key(url: str) -> str:
    """Canonical key: the YouTube video id when present, else the URL without query/fragment."""
    m = re.search(r"(?:v=|youtu\.be/|shorts/|embed/)([A-Za-z0-9_-]{11})", url or "")
    return f"yt:{m.group(1)}" if m else (url or "").split("#")[0].split("?")[0].rstrip("/").lower()


def used_references(store) -> dict[str, str]:
    """reference key -> video id that already used it."""
    return {r.get("key", "")[len("reference:"):]: r.get("video_id", "") for r in store.rows("ContentMemory")
            if r.get("kind") == "reference"}


def record_reference(store, video_id: str, url: str) -> dict:
    """Record a reference for this video. Refuses one already used by a different video."""
    key = reference_key(url)
    prev = used_references(store).get(key)
    if prev and prev != video_id:
        return {"ok": False, "error": f"reference already used for {prev}; pick a different reference video"}
    if not prev:
        store.append("ContentMemory", {"recorded_at": iso(utcnow()), "video_id": video_id, "kind": "reference",
                                       "key": f"reference:{key}", "fingerprint": "", "text": url[:500]})
    return {"ok": True, "key": key}
