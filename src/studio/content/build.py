"""Assemble a video from owner resources: still images (one per scene) and a narration track.

Deterministic ffmpeg assembly. Each image gets slow camera motion (zoom in, zoom out or pan, rotating so
consecutive scenes never move the same way) and scenes cross-fade into each other. With narration, the
scene lengths are fitted so the picture ends with the voice. Short = 1080x1920, long = 1920x1080.
"""
from __future__ import annotations

import subprocess
from pathlib import Path

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp"}
AUDIO_EXTS = {".wav", ".mp3", ".m4a", ".webm", ".ogg", ".aac"}
VIDEO_EXTS = {".mp4", ".mov", ".webm", ".mkv"}
FPS = 30
SIZES = {"short": (1080, 1920), "long": (1920, 1080)}
MOTIONS = ("zoom_in", "pan_right", "zoom_out", "pan_left")


def list_resources(folder: Path) -> tuple[list[Path], list[Path]]:
    """(images sorted by name, audio files sorted by name) in a resource/<date> folder."""
    files = sorted(p for p in folder.iterdir() if p.is_file())
    images = [p for p in files if p.suffix.lower() in IMAGE_EXTS and not p.name.lower().startswith("thumb")]
    audio = [p for p in files if p.suffix.lower() in AUDIO_EXTS]
    return images, audio


def scene_length(n_images: int, total: float, transition: float) -> float:
    """Length of each scene so n scenes with (n-1) cross-fades last `total` seconds."""
    if n_images < 1:
        raise ValueError("no images")
    return (total + (n_images - 1) * transition) / n_images


def _motion(kind: str, frames: int, w: int, h: int) -> str:
    z_step = 0.10 / max(frames, 1)
    if kind == "zoom_in":
        z, x, y = f"1+{z_step}*on", "iw/2-(iw/zoom/2)", "ih/2-(ih/zoom/2)"
    elif kind == "zoom_out":
        z, x, y = f"1.10-{z_step}*on", "iw/2-(iw/zoom/2)", "ih/2-(ih/zoom/2)"
    elif kind == "pan_right":
        z, x, y = "1.08", f"(iw-iw/zoom)*on/{frames}", "ih/2-(ih/zoom/2)"
    else:  # pan_left
        z, x, y = "1.08", f"(iw-iw/zoom)*(1-on/{frames})", "ih/2-(ih/zoom/2)"
    return f"zoompan=z='{z}':x='{x}':y='{y}':d={frames}:s={w}x{h}:fps={FPS}"


def _pick_motion(motions: list[str] | None, i: int) -> str:
    """The planned camera move for image i, else the rotation. Unknown names fall back to the rotation."""
    if motions and i < len(motions) and motions[i] in ("zoom_in", "zoom_out", "pan_left", "pan_right"):
        return motions[i]
    return MOTIONS[i % len(MOTIONS)]


def build_video(images: list[Path], out: Path, narration: Path | None = None,
                seconds_per_image: float = 4.0, width: int = 1920, height: int = 1080,
                transition: float = 0.5, motions: list[str] | None = None,
                scene_seconds: list[float] | None = None, captions_ass: Path | None = None) -> Path:
    if not images:
        raise ValueError("no images: add at least one image to the resource folder")
    out.parent.mkdir(parents=True, exist_ok=True)
    n = len(images)
    if narration is not None:
        total = duration_seconds(narration)
        length = scene_length(n, total, transition if n > 1 else 0.0)
    else:
        length = seconds_per_image
    if scene_seconds is not None and len(scene_seconds) == n and n > 1:
        # each picture changes exactly when its line starts: scene i is shown for its own length plus the cross-fade into the next
        transition = min(transition, max(0.1, min(scene_seconds) / 3))
        lengths = [scene_seconds[i] + (transition if i < n - 1 else 0.0) for i in range(n)]
    else:
        if n > 1 and length <= transition + 0.2:
            transition = max(0.0, length / 3)
        lengths = [length] * n
    cmd = ["ffmpeg", "-v", "error", "-y"]
    for img, ln in zip(images, lengths):
        cmd += ["-loop", "1", "-t", f"{ln:.3f}", "-i", str(img)]
    if narration is not None:
        cmd += ["-i", str(narration)]
    # oversample 1.25x before zoompan so motion stays smooth, then crop to cover the frame
    sw, sh = int(width * 1.25) // 2 * 2, int(height * 1.25) // 2 * 2
    parts = []
    for i in range(n):
        frames = max(int(round(lengths[i] * FPS)), 2)
        parts.append(f"[{i}:v]scale={sw}:{sh}:force_original_aspect_ratio=increase,crop={sw}:{sh},setsar=1,"
                     f"{_motion(_pick_motion(motions, i), frames, width, height)},"
                     f"trim=duration={lengths[i]:.3f},setpts=PTS-STARTPTS,format=yuv420p[s{i}]")
    last = "s0"
    offset = 0.0
    for i in range(1, n):
        offset += lengths[i - 1] - transition
        parts.append(f"[{last}][s{i}]xfade=transition=fade:duration={transition:.3f}:offset={offset:.3f}[x{i}]")
        last = f"x{i}"
    if captions_ass is not None:
        esc = str(captions_ass).replace("\\", "/").replace(":", "\\:").replace("'", "\\'")
        parts.append(f"[{last}]ass='{esc}'[vout]")
        last = "vout"
    cmd += ["-filter_complex", ";".join(parts), "-map", f"[{last}]"]
    if narration is not None:
        cmd += ["-map", f"{n}:a", "-c:a", "aac", "-b:a", "192k", "-shortest"]
    cmd += ["-r", str(FPS), "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", str(out)]
    subprocess.run(cmd, check=True, timeout=1800)
    return out


def duration_seconds(path: Path) -> float:
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                        "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
                       capture_output=True, text=True, check=True, timeout=60)
    return float(r.stdout.strip())


def video_size(path: Path) -> tuple[int, int]:
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                        "-of", "csv=p=0", str(path)], capture_output=True, text=True, check=True, timeout=60)
    w, h = r.stdout.strip().split(",")[:2]
    return int(w), int(h)


def clean_voice(src: Path, dst: Path, keep_pause_s: float = 0.25, threshold_db: float = -40.0) -> Path:
    """Remove blank and dead air from a voice recording and level it.

    Silences longer than `keep_pause_s` are shortened to that length (natural pauses stay, dead air goes).
    Then high-pass to remove rumble and loudnorm to -16 LUFS / -1.5 dBTP so the voice is even and clear.
    """
    dst.parent.mkdir(parents=True, exist_ok=True)
    thr = f"{threshold_db}dB"
    af = (
        "highpass=f=80,"
        f"silenceremove=start_periods=1:start_silence={keep_pause_s}:start_threshold={thr},"
        f"silenceremove=stop_periods=-1:stop_silence={keep_pause_s}:stop_threshold={thr},"
        "loudnorm=I=-16:TP=-1.5:LRA=11"
    )
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-af", af, "-ar", "48000",
                    "-c:a", "pcm_s16le", str(dst)], check=True, timeout=600)
    return dst


def image_shape_warnings(images: list[Path], width: int, height: int, tolerance: float = 0.05) -> list[str]:
    """Images whose shape differs from the video's. They are cropped to fit, so the owner is told before the build."""
    from PIL import Image
    want = width / height
    out = []
    for img in images:
        try:
            with Image.open(img) as im:
                w, h = im.size
        except Exception:  # noqa: BLE001 - an unreadable image is reported by the build itself
            continue
        if abs(w / h - want) / want > tolerance:
            out.append(f"{img.name} is {w} by {h}; it will be cropped to {width} by {height}")
    return out
