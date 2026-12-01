#!/usr/bin/env python3
"""Study reference videos: download, cut into frames, measure, build contact sheets, then DELETE the downloaded video.

Run on your own computer (YouTube blocks cloud servers). Needs: Python 3.10+, ffmpeg, `pip install yt-dlp pillow`.

    python study_video.py https://youtube.com/shorts/AAAA https://youtube.com/shorts/BBBB --out reference_study

For each video it writes  <out>/<video id>/  with
    frames/      timestamped JPEGs: 4 per second for the first 3 s (the hook), then 1 per second, plus one frame at every cut
    sheets/      contact sheets (12 timestamped frames each) so a few images show the whole video
    metrics.json duration, cuts, shot length, brightness, palette, motion per second, text words per frame (only if tesseract exists)
    info.json    title, channel, upload date, URL (metadata only)
The downloaded video file is deleted completely (the script checks that it is gone). Only frames and numbers are kept: upload the
<out> folder to Drive (References/Studies) and tell Claude. The frames are for studying style only; never reuse the footage, script or text.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HOOK_SECONDS, HOOK_FPS, BODY_FPS = 3.0, 4, 1
CUT_THRESHOLD = 0.25          # ffmpeg scene-change score above which a frame is a cut
THUMB_W = 540                 # stored frame width
SHEET_COLS, SHEET_ROWS = 4, 3


def video_id(url: str) -> str:
    m = re.search(r"(?:shorts/|v=|youtu\.be/)([A-Za-z0-9_-]{6,})", url)
    return m.group(1) if m else re.sub(r"\W+", "_", url)[-24:]


def run(cmd: list[str], **kw) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


def fetch(url: str, workdir: Path) -> tuple[Path, dict]:
    """Download the best video up to 1080p into workdir. Returns (file, info)."""
    out = workdir / "video.%(ext)s"
    cmd = [sys.executable, "-m", "yt_dlp", "--no-playlist", "--no-warnings", "-f", "bv*[height<=1080]+ba/b[height<=1080]/b",
           "--merge-output-format", "mp4", "--write-info-json", "-o", str(out), url]
    r = run(cmd, timeout=900)
    files = [p for p in workdir.glob("video.*") if p.suffix.lower() in (".mp4", ".mkv", ".webm", ".mov")]
    if r.returncode != 0 or not files:
        raise RuntimeError("download failed: " + (r.stderr or r.stdout).strip()[-300:])
    info = {}
    ij = workdir / "video.info.json"
    if ij.exists():
        raw = json.loads(ij.read_text(encoding="utf-8"))
        info = {k: raw.get(k) for k in ("title", "uploader", "channel", "upload_date", "duration", "width", "height", "fps")}
    info["url"] = url
    return files[0], info


def probe_duration(video: Path) -> float:
    r = run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(video)])
    return float(r.stdout.strip())


def cut_times(video: Path, threshold: float = CUT_THRESHOLD) -> list[float]:
    """Times (s) where the picture changes a lot (a cut or a hard transition)."""
    r = run(["ffmpeg", "-hide_banner", "-i", str(video), "-vf", f"select='gt(scene,{threshold})',showinfo", "-an", "-f", "null", "-"])
    return sorted({round(float(t), 2) for t in re.findall(r"pts_time:([0-9.]+)", r.stderr)})


def sample_times(duration: float) -> list[float]:
    ts = [i / HOOK_FPS for i in range(int(min(HOOK_SECONDS, duration) * HOOK_FPS))]
    t = HOOK_SECONDS
    while t < duration - 0.05:
        ts.append(round(t, 2))
        t += 1.0 / BODY_FPS
    return ts


def grab(video: Path, t: float, dest: Path) -> bool:
    r = run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.3f}", "-i", str(video), "-frames:v", "1", "-vf", f"scale={THUMB_W}:-2", "-q:v", "3", str(dest)])
    return r.returncode == 0 and dest.exists()


def extract_frames(video: Path, frames_dir: Path, duration: float, cuts: list[float]) -> list[tuple[float, Path, str]]:
    frames_dir.mkdir(parents=True, exist_ok=True)
    out: list[tuple[float, Path, str]] = []
    want = [(t, "t") for t in sample_times(duration)] + [(min(c + 0.05, max(duration - 0.05, 0)), "cut") for c in cuts]
    for t, kind in sorted(want):
        p = frames_dir / f"{kind}_{t:06.2f}.jpg"
        if grab(video, t, p):
            out.append((t, p, kind))
    return out


def shot_stats(cuts: list[float], duration: float) -> dict:
    edges = [0.0] + [c for c in cuts if 0 < c < duration] + [duration]
    lens = [round(b - a, 2) for a, b in zip(edges, edges[1:]) if b - a > 0.05]
    return {"cuts": len(cuts), "shots": len(lens), "avg_shot_s": round(sum(lens) / len(lens), 2) if lens else duration,
            "shortest_shot_s": min(lens) if lens else duration, "longest_shot_s": max(lens) if lens else duration,
            "cuts_per_10s": round(len(cuts) / duration * 10, 2) if duration else 0, "shot_lengths_s": lens}


def frame_metrics(frames: list[tuple[float, Path, str]]) -> list[dict]:
    from PIL import Image, ImageChops, ImageStat
    tess = shutil.which("tesseract")
    rows, prev = [], None
    for t, p, kind in frames:
        if kind != "t":
            continue
        im = Image.open(p).convert("RGB")
        small = im.resize((96, 96))
        pal = small.quantize(5).convert("RGB").getcolors(96 * 96) or []
        top = sorted(pal, reverse=True)[:4]
        row = {"t": round(t, 2), "brightness": round(ImageStat.Stat(im.convert("L")).mean[0], 1),
               "palette": ["#%02x%02x%02x" % c for _, c in top],
               "motion": round(ImageStat.Stat(ImageChops.difference(small.convert("L"), prev)).mean[0], 1) if prev is not None else None}
        if tess:
            r = run([tess, str(p), "-", "--psm", "11"])
            row["text_words"] = len(re.findall(r"[A-Za-z0-9]{2,}", r.stdout))
        rows.append(row)
        prev = small.convert("L")
    return rows


def contact_sheets(frames: list[tuple[float, Path, str]], sheets_dir: Path) -> list[Path]:
    from PIL import Image, ImageDraw
    sheets_dir.mkdir(parents=True, exist_ok=True)
    chosen = [f for f in frames if f[2] == "t"]
    per = SHEET_COLS * SHEET_ROWS
    out = []
    for n in range(0, len(chosen), per):
        group = chosen[n:n + per]
        ims = [Image.open(p).convert("RGB") for _, p, _ in group]
        w = 270
        hs = [int(im.height * w / im.width) for im in ims]
        h = max(hs)
        sheet = Image.new("RGB", (w * SHEET_COLS, h * SHEET_ROWS), "#111")
        d = ImageDraw.Draw(sheet)
        for i, (im, (t, _, _)) in enumerate(zip(ims, group)):
            x, y = (i % SHEET_COLS) * w, (i // SHEET_COLS) * h
            sheet.paste(im.resize((w, int(im.height * w / im.width))), (x, y))
            d.rectangle([x, y, x + 62, y + 16], fill="#000")
            d.text((x + 4, y + 2), f"{t:5.2f}s", fill="#fff")
        dest = sheets_dir / f"sheet_{n // per + 1:02d}.jpg"
        sheet.save(dest, quality=85)
        out.append(dest)
    return out


def process_video(video: Path, out_dir: Path, info: dict | None = None) -> dict:
    """Frames, sheets and metrics for a local video file. Does not delete the file (fetch_and_study does)."""
    duration = probe_duration(video)
    cuts = cut_times(video)
    frames = extract_frames(video, out_dir / "frames", duration, cuts)
    metrics = {"duration_s": round(duration, 2), "frames": len(frames), **shot_stats(cuts, duration), "cut_times_s": cuts,
               "per_second": frame_metrics(frames)}
    sheets = contact_sheets(frames, out_dir / "sheets")
    metrics["sheets"] = [p.name for p in sheets]
    (out_dir / "metrics.json").write_text(json.dumps(metrics, indent=1), encoding="utf-8")
    if info:
        (out_dir / "info.json").write_text(json.dumps(info, indent=1), encoding="utf-8")
    return metrics


def delete_completely(path: Path) -> bool:
    """Remove a folder and everything in it, then check it is really gone."""
    shutil.rmtree(path, ignore_errors=True)
    return not path.exists()


def fetch_and_study(url: str, out_root: Path) -> dict:
    vid = video_id(url)
    out_dir = out_root / vid
    tmp = Path(tempfile.mkdtemp(prefix="study_dl_"))
    try:
        video, info = fetch(url, tmp)
        metrics = process_video(video, out_dir, info)
    finally:
        gone = delete_completely(tmp)                       # the downloaded video never stays on disk
    if not gone:
        raise RuntimeError(f"could not delete the downloaded video in {tmp}; delete that folder yourself")
    return {"id": vid, "folder": str(out_dir), "video_deleted": True, "shots": metrics["shots"], "avg_shot_s": metrics["avg_shot_s"],
            "duration_s": metrics["duration_s"]}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("urls", nargs="+")
    ap.add_argument("--out", default="reference_study")
    a = ap.parse_args(argv)
    for tool in ("ffmpeg", "ffprobe"):
        if not shutil.which(tool):
            print(f"{tool} is not installed", file=sys.stderr)
            return 2
    code = 0
    for url in a.urls:
        try:
            print(json.dumps(fetch_and_study(url, Path(a.out))))
        except Exception as e:  # noqa: BLE001 - report and carry on with the next video
            print(json.dumps({"id": video_id(url), "error": str(e)[:400]}))
            code = 1
    return code


if __name__ == "__main__":
    sys.exit(main())
