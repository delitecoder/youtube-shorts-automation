"""Motion-graphics videos: no pictures needed, the content itself is drawn.

HyperFrames (HTML + GSAP, rendered frame by frame in Chromium) draws the body: one animated graphic per scene (counters, flows,
lists, comparisons, timelines) with word-by-word captions and cause-driven transitions. Remotion (React) draws the opening title
card, the end card and the thumbnail. ffmpeg joins them and carries the voice and effects. The owner's pictures are optional.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

from studio.editorial import storyboard as sb_mod
from studio.video import hyperframes as hfr

ROOT = Path(__file__).resolve().parents[3]
REMOTION_DIR = ROOT / "renderer" / "remotion"
CHROME = Path("/opt/pw-browsers/chromium-1243/chrome-linux64/chrome")
INTRO_S, OUTRO_S = 1.6, 2.0
BRAND = "DELITECODER"
# the graphic types the brief may use (custom and image need files, so they are left to the full studio pipeline)
ALLOWED = ("title", "bullets", "code", "diagram", "stat", "comparison", "timeline", "question", "three",
           "kinetic", "exploded", "flow", "image")   # image: a licensed photo from the resource folder (`asset` = file name)


def problems(brief: dict) -> list[str]:
    """Checks for a brief that will be drawn as motion graphics: every scene has a graphic with the fields its type needs."""
    out: list[str] = []
    scenes = [s for s in (brief.get("scenes") or []) if isinstance(s, dict)]
    if not scenes:
        return ["scenes are missing: write one scene per spoken line, each with a graphic"]
    for i, sc in enumerate(scenes, 1):
        g = sb_mod.normalize_visual(sc.get("graphic") or {})
        need = sb_mod.VISUAL_TYPES.get(g.get("type"))
        if g.get("type") not in ALLOWED or need is None:
            out.append(f"scene {i}: graphic.type must be one of {list(ALLOWED)}")
            continue
        missing = sorted(k for k in need if not g.get(k))
        if missing:
            out.append(f"scene {i}: graphic ({g['type']}) is missing {missing}")
        if not str(sc.get("narration") or "").strip():
            out.append(f"scene {i}: narration is empty")
    types = [(sc.get("graphic") or {}).get("type") for sc in scenes]
    if len(scenes) >= 3 and len(set(types)) < 2:
        out.append("use at least two different graphic types so the video does not look repeated")
    for i in range(1, len(types)):
        if types[i] and types[i] == types[i - 1]:
            out.append(f"scene {i + 1}: same graphic type as scene {i}; vary the technique between neighbouring scenes")
    return out


def _label(sc: dict, g: dict) -> str:
    t = str(sc.get("on_screen_text") or sc.get("purpose") or g.get("headline") or g.get("label") or "").strip()
    return " ".join(t.split()[:4])


def storyboard_from_brief(brief: dict, units: list[str], fmt: str, title: str) -> dict:
    """The brief's scenes as a studio storyboard that the HyperFrames renderer understands. One graphic per spoken line."""
    scenes_in = [s for s in (brief.get("scenes") or []) if isinstance(s, dict)]
    scenes = []
    for i, text in enumerate(units):
        sc = scenes_in[i] if i < len(scenes_in) else {}
        g = sb_mod.normalize_visual(sc.get("graphic") or {})
        if g.get("type") not in ALLOWED or not all(g.get(k) for k in sb_mod.VISUAL_TYPES.get(g.get("type"), {"x"})):
            sentences = [x.strip() for x in re.split(r"(?<=[.!?])\s+", text) if x.strip()]
            g = {"type": "bullets", "items": [s[:60] for s in sentences[:3]]} if len(sentences) > 1 else {"type": "title", "headline": text[:70]}
        scenes.append({"narration": text, "on_screen_text": _label(sc, g), "transition": "fade", "visual": g})
    return {"video_id": "CONTENT-" + re.sub(r"\W+", "", title)[:20].upper(), "format": fmt, "topic": title, "scenes": scenes,
            "series_label": BRAND, "compact": True, "style": {"captions": "underline"}}


def available() -> tuple[bool, str]:
    if not hfr.available():
        return False, "HyperFrames is not installed (npm ci --prefix renderer/hyperframes)"
    return True, ""


def remotion_available() -> bool:
    return (REMOTION_DIR / "node_modules" / ".bin" / "remotion").exists() and CHROME.exists()


def _remotion(kind: str, title: str, subtitle: str, w: int, h: int, out: Path, seconds: float, still_frame: int | None = None) -> Path:
    props = json.dumps({"kind": kind, "title": title, "subtitle": subtitle, "width": w, "height": h, "seconds": seconds, "brand": BRAND})
    common = ["--props=" + props, "--browser-executable=" + str(CHROME), "--chrome-mode=chrome-for-testing", "--log=error"]
    exe = str(REMOTION_DIR / "node_modules" / ".bin" / "remotion")
    if still_frame is not None:
        cmd = [exe, "still", "src/index.ts", "Card", str(out), f"--frame={still_frame}", *common]
    else:
        cmd = [exe, "render", "src/index.ts", "Card", str(out), "--codec=h264", "--pixel-format=yuv420p", *common]
    r = subprocess.run(cmd, cwd=REMOTION_DIR, capture_output=True, text=True, timeout=900)
    if r.returncode != 0 or not out.exists():
        raise RuntimeError("remotion failed: " + (r.stderr or r.stdout)[-300:])
    return out


def render(brief: dict, units: list[str], timings: list[dict], voice: Path, work: Path, w: int, h: int, title: str,
           title_words: str, fmt: str, out: Path) -> dict:
    """Render the whole video. Returns {"video", "thumbnail", "engines"}. `voice` is the finished sound (voice + effects)."""
    from studio.subtitles import captions
    sb = storyboard_from_brief(brief, units, fmt, title)
    tm = [{"start": t["start"], "end": t["end"], "speech_start": t["start"], "speech_end": t["speech_end"]} for t in timings]
    caps = captions.build(sb["scenes"], tm)
    gw = work / "graphics"
    if gw.exists():
        shutil.rmtree(gw)
    gw.mkdir(parents=True)
    (gw / "assets").mkdir()
    for sc in sb["scenes"]:                      # photos named in the brief come from the resource folder
        v = sc["visual"]
        if v.get("type") == "image" and v.get("asset"):
            src_img = work / "src" / Path(v["asset"]).name
            if not src_img.exists():
                raise RuntimeError(f"image {v['asset']} is not in the resource folder")
            shutil.copy(src_img, gw / "assets" / src_img.name)
    proj = hfr.build(sb, tm, caps, gw, BRAND)
    body = gw / "body.mp4"
    hfr.render(proj, voice, body, tm[-1]["end"])
    engines = ["hyperframes"]
    parts = [body]
    thumb = gw / "thumbnail.jpg"
    if remotion_available():
        intro = _remotion("intro", title_words or title, "", w, h, gw / "intro_raw.mp4", INTRO_S)
        outro = _remotion("outro", "FOLLOW FOR MORE", "A new explainer every day", w, h, gw / "outro_raw.mp4", OUTRO_S)
        _remotion("thumb", title_words or title, "", *_thumb_size(fmt), thumb, 1, still_frame=25)
        engines.append("remotion")
        parts = [_with_silence(intro, gw / "intro.mp4"), body, _with_silence(outro, gw / "outro.mp4")]
    else:
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "1.0", "-i", str(body), "-frames:v", "1", str(thumb)], check=True)
    _join(parts, out)
    _master(out)
    return {"video": out, "thumbnail": thumb, "engines": engines + ["ffmpeg"]}


def _master(video: Path, lufs: float = -14.0, tp: float = -1.0) -> None:
    """Final loudness step: two-pass EBU R128 to the owner's master (-14 LUFS, -1 dBTP). The voice mix is only -16 LUFS,
    so without this the Short ships quiet. Video is copied untouched; only the audio is replaced."""
    from studio.audio import mastering
    src_wav = video.with_name(video.stem + ".src.wav")
    out_wav = video.with_name(video.stem + ".mastered.wav")
    tmp = video.with_name(video.stem + ".master.mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(video), "-vn", "-ac", "2", "-ar", "48000", str(src_wav)], check=True)
    mastering.normalize_two_pass(src_wav, out_wav, lufs=lufs, tp=tp, channels=2)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(video), "-i", str(out_wav), "-map", "0:v:0", "-map", "1:a:0",
                    "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(tmp)], check=True)
    tmp.replace(video)
    for f in (src_wav, out_wav):
        f.unlink(missing_ok=True)


def _thumb_size(fmt: str) -> tuple[int, int]:
    from studio.content import creative
    return tuple(creative.SIZES[fmt]["thumbnail"])


def _with_silence(clip: Path, dst: Path) -> Path:
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(clip), "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-shortest",
                    "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "30", "-c:a", "aac", "-b:a", "192k", str(dst)],
                   check=True, timeout=300)
    return dst


def _join(parts: list[Path], out: Path) -> Path:
    cmd = ["ffmpeg", "-v", "error", "-y"]
    for p in parts:
        cmd += ["-i", str(p)]
    n = len(parts)
    norm = "".join(f"[{i}:v]fps=30,format=yuv420p,setsar=1[v{i}];[{i}:a]aresample=48000,aformat=channel_layouts=stereo[a{i}];" for i in range(n))
    cat = "".join(f"[v{i}][a{i}]" for i in range(n)) + f"concat=n={n}:v=1:a=1[v][a]"
    cmd += ["-filter_complex", norm + cat, "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "medium", "-crf", "18",
            "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(out)]
    subprocess.run(cmd, check=True, timeout=1800)
    return out
