"""Assemble a video from owner resources: still images (one per scene) and an optional narration track.

Deterministic ffmpeg assembly, 1920x1080 by default. Each image is scaled to fit, padded, and held
for `seconds_per_image`. The narration, if given, sets the length of the video.
"""
from __future__ import annotations

import subprocess
import tempfile
from pathlib import Path

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp"}


def list_resources(folder: Path) -> tuple[list[Path], list[Path]]:
    """(images sorted by name, audio files sorted by name) in a resource/<date> folder."""
    files = sorted(p for p in folder.iterdir() if p.is_file())
    images = [p for p in files if p.suffix.lower() in IMAGE_EXTS]
    audio = [p for p in files if p.suffix.lower() in {".wav", ".mp3", ".m4a", ".webm", ".ogg"}]
    return images, audio


def build_video(images: list[Path], out: Path, narration: Path | None = None,
                seconds_per_image: float = 4.0, width: int = 1920, height: int = 1080) -> Path:
    if not images:
        raise ValueError("no images: add at least one image to the resource folder")
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        lst = Path(tmp) / "list.txt"
        lines = []
        for img in images:
            lines.append(f"file '{img.resolve().as_posix()}'")
            lines.append(f"duration {seconds_per_image}")
        lines.append(f"file '{images[-1].resolve().as_posix()}'")  # concat demuxer needs the last file again
        lst.write_text("\n".join(lines) + "\n", encoding="utf-8")
        vf = (f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
              f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p")
        cmd = ["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(lst)]
        if narration is not None:
            cmd += ["-i", str(narration), "-map", "0:v", "-map", "1:a", "-shortest", "-c:a", "aac", "-b:a", "192k"]
        cmd += ["-vf", vf, "-r", "30", "-c:v", "libx264", "-preset", "medium", "-crf", "20",
                "-movflags", "+faststart", str(out)]
        subprocess.run(cmd, check=True, timeout=900)
    return out


def duration_seconds(path: Path) -> float:
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                        "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
                       capture_output=True, text=True, check=True, timeout=60)
    return float(r.stdout.strip())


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
