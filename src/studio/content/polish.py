"""What turns still images into a finished video: a natural voice per scene, words on screen, sound effects, a thumbnail.

Voice: Google Chirp 3 HD (en-IN), then Edge, then the offline Kokoro voice. One clip per scene, each followed by a short pause,
so the picture changes exactly when the next line starts. Words: karaoke-style captions (the word being spoken lights up) and
a title chip, written as an ASS file that ffmpeg burns in. Effects: a soft whoosh at each scene change (the owner's Earshot
library when it is synced, otherwise a generated one). Thumbnail: the title words on the owner's thumbnail picture or scene 1.
"""
from __future__ import annotations

import dataclasses
import random
import re
import subprocess
from pathlib import Path

from studio.content import creative

PAUSE_S = 0.35            # breathing room after every scene's line
FONT = "Inter"
FONT_FILES = ("/usr/share/fonts/opentype/inter/Inter-ExtraBold.otf", "/usr/share/fonts/opentype/inter/Inter-Bold.otf",
              "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")


def voice_units(brief: dict) -> list[str]:
    """The lines to speak, one per scene: the scene cards if the paragraph count matches, else the paragraphs of the script."""
    if any(isinstance(sc, dict) and sc.get("beats") for sc in (brief.get("scenes") or [])):
        return [str(b.get("narration") or "").strip() for b in creative.beats_of(brief) if str(b.get("narration") or "").strip()]
    scenes = [str(s.get("narration") or "").strip() for s in (brief.get("scenes") or []) if isinstance(s, dict)]
    n = brief.get("narration")
    text = "\n\n".join(n) if isinstance(n, list) else str(n or "")
    paras = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    if scenes and all(scenes) and (not paras or len(paras) != len(scenes)) and not paras:
        return scenes
    if paras:
        return paras
    return scenes or creative.narration_lines(brief)


def _dur(path: Path) -> float:
    from studio.content import build
    return build.duration_seconds(path)


class NaturalVoiceUnavailable(RuntimeError):
    """Google and Edge voices both failed. The robotic offline voice is never used unless the owner allows it."""


def synth_voice(ctx, units: list[str], work: Path, allow_robotic: bool = False) -> tuple[Path, list[dict], str]:
    """Natural voice for each unit. Returns (voice wav, timings [{start, speech_end, end}], provider)."""
    from studio.audio import tts
    outdir = work / "tts"
    outdir.mkdir(parents=True, exist_ok=True)
    s = dataclasses.replace(ctx.s, tts_provider="google", tts_fallbacks=("edge", "kokoro") if allow_robotic else ("edge",))
    try:
        clips, provider, _ = tts.synthesize_all(units, outdir, s, ctx.store, log=lambda m: None)
    except Exception as e:  # noqa: BLE001
        raise NaturalVoiceUnavailable(f"the natural voice is unavailable ({str(e)[:200]}). If this mentions a key, check the Google text-to-speech key; "
                                      "if it mentions a quota or 429, wait a minute and build again; or record your own voice in the app.") from e
    padded, timings, t = [], [], 0.0
    for i, c in enumerate(clips):
        speech = _dur(c)
        p = outdir / f"padded_{i + 1}.wav"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(c), "-af", f"apad=pad_dur={PAUSE_S}", "-ar", "48000", "-ac", "1",
                        "-c:a", "pcm_s16le", str(p)], check=True, timeout=120)
        total = _dur(p)
        timings.append({"start": t, "speech_end": t + speech, "end": t + total})
        t += total
        padded.append(p)
    lst = outdir / "padded.txt"
    lst.write_text("".join(f"file '{p.resolve().as_posix()}'\n" for p in padded), encoding="utf-8")
    dest = work / "voice_natural.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c:a", "pcm_s16le", str(dest)],
                   check=True, timeout=300)
    return dest, timings, provider


def timings_from_words(units: list[str], total: float) -> list[dict]:
    """A recorded voice has no per-scene clips: share its length between scenes by word count."""
    words = [max(1, len(u.split())) for u in units]
    t, out = 0.0, []
    for w in words:
        d = total * w / sum(words)
        out.append({"start": t, "speech_end": t + d - PAUSE_S * 0.5, "end": t + d})
        t += d
    return out


# ------------------------------------------------------------------ words on screen
def _ass_time(t: float) -> str:
    cs = int(round(t * 100))
    return f"{cs // 360000}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"


def _esc(w: str) -> str:
    return w.replace("\\", "").replace("{", "(").replace("}", ")")


def make_ass(units: list[str], timings: list[dict], width: int, height: int, title_words: str = "") -> str:
    from studio.subtitles import captions
    vertical = height > width
    size = 74 if vertical else 58
    margin_v = int(height * 0.22) if vertical else int(height * 0.10)     # clear of YouTube's own buttons and caption area
    head = (
        "[Script Info]\nScriptType: v4.00+\n" f"PlayResX: {width}\nPlayResY: {height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n"
        "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, "
        "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        # colours are &HAABBGGRR: spoken word = warm yellow, rest = white, dark outline
        f"Style: Cap,{FONT},{size},&H0030D5FF,&H00FFFFFF,&H00201010,&H80000000,1,0,0,0,100,100,0,0,1,{5 if vertical else 4},2,2,70,70,{margin_v},1\n"
        f"Style: Chip,{FONT},{int(size * 0.85)},&H00FFFFFF,&H00FFFFFF,&H00201010,&H80000000,1,0,0,0,100,100,2,0,1,4,2,8,70,70,{int(height * 0.07)},1\n\n"
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n")
    lines = []
    if title_words.strip():
        end = min(3.2, timings[0]["end"] if timings else 3.2)
        lines.append(f"Dialogue: 1,{_ass_time(0.2)},{_ass_time(end)},Chip,,0,0,0,,{{\\fad(250,350)}}{_esc(title_words.strip().upper())}")
    for u, tm in zip(units, timings):
        words = captions.word_times(u, tm["start"], tm["speech_end"])
        for ch in captions.chunk(words):
            parts = []
            for (w, a, b) in ch["words"]:
                parts.append(f"{{\\k{max(1, int(round((b - a) * 100)))}}}{_esc(w)}")
            end = min(ch["end"] + 0.12, tm["end"])
            lines.append(f"Dialogue: 0,{_ass_time(ch['start'])},{_ass_time(end)},Cap,,0,0,0,,{{\\fad(60,60)}}{' '.join(parts)}")
    return head + "\n".join(lines) + "\n"


# ------------------------------------------------------------------ effects
def sfx_mix(voice: Path, cut_times: list[float], out: Path, lib_dir: Path | None, seed: int = 7) -> tuple[Path, list[str]]:
    """The voice with a soft whoosh at each scene change (and a gentle pop at the start). Returns (wav, sources used)."""
    import numpy as np
    from studio.audio import mix
    lib = mix.Library.load(lib_dir) if lib_dir and Path(lib_dir).exists() else mix.Library()
    rnd = random.Random(seed)
    v = mix.read_audio(voice)
    track = np.zeros(len(v) + mix.SR, np.float32)
    used: list[str] = []
    for i, t in enumerate([0.0] + cut_times):
        kind = "pop" if i == 0 else "whoosh"
        a = lib.pick(kind, rnd)
        if a:
            x = mix.read_audio(a.path)[: int(1.2 * mix.SR)]
            used.append(f"{a.source} ({a.license})")
        else:
            x = mix.synth_sfx(kind, seed + i)
            used.append("generated")
        x = x * (10 ** (-17 / 20) / (float(np.abs(x).max()) + 1e-9))       # about -17 dB below full scale: present, never over the voice
        s = max(0, int((t - (0.15 if i else 0.0)) * mix.SR))
        track[s:s + len(x)] += x[: len(track) - s]
    mixed = v + track[: len(v)]
    peak = float(np.abs(mixed).max())
    if peak > 0.95:
        mixed = mixed * (0.95 / peak)
    mix.write_wav(out, mixed)
    return out, sorted(set(used))


# ------------------------------------------------------------------ thumbnail
def _font(size: int):
    from PIL import ImageFont
    for f in FONT_FILES:
        try:
            return ImageFont.truetype(f, size)
        except OSError:
            continue
    return ImageFont.load_default()


def fit_whole(src, size: tuple[int, int]):
    """Fit the whole picture inside `size` without cropping; a darkened, blurred cover copy fills the bars.
    A picture that already has the right shape (within 2 %) simply fills the frame."""
    from PIL import Image, ImageEnhance, ImageFilter, ImageOps
    w, h = size
    if abs(src.width / src.height - w / h) <= 0.02 * (w / h):
        return src.resize((w, h), Image.LANCZOS)
    bg = ImageOps.fit(src, (w, h), Image.LANCZOS).filter(ImageFilter.GaussianBlur(radius=max(w, h) // 40))
    bg = ImageEnhance.Brightness(bg).enhance(0.7)
    fg = ImageOps.contain(src, (w, h), Image.LANCZOS)
    bg.paste(fg, ((w - fg.width) // 2, (h - fg.height) // 2))
    return bg


def make_thumbnail(picture: Path, words: str, out: Path, size: tuple[int, int]) -> Path:
    """The whole picture (never cropped: a blurred copy fills any spare space) with the title words in bold white with a
    dark outline, as a JPEG under 1.9 MB."""
    from PIL import Image, ImageDraw
    w, h = size
    src = Image.open(picture).convert("RGB")
    im = fit_whole(src, (w, h))
    txt = " ".join(words.split()).upper()
    if txt:
        d = ImageDraw.Draw(im)
        fs = int(h * (0.085 if h > w else 0.16))
        while fs > 24:
            f = _font(fs)
            lines = _wrap(d, txt, f, int(w * 0.84))
            hh = sum(d.textbbox((0, 0), ln, font=f)[3] for ln in lines) + int(fs * 0.25) * (len(lines) - 1)
            if len(lines) <= 3 and hh < h * 0.4:
                break
            fs -= 4
        f = _font(fs)
        lines = _wrap(d, txt, f, int(w * 0.84))
        lh = int(fs * 1.15)
        y = int(h * 0.08) if h > w else int(h * 0.10)      # the top: the picture's subject usually sits in the middle and lower part
        for ln in lines:
            tw = d.textbbox((0, 0), ln, font=f)[2]
            d.text(((w - tw) // 2, y), ln, font=f, fill="#FFFFFF", stroke_width=max(4, fs // 9), stroke_fill="#101018")
            y += lh
    out.parent.mkdir(parents=True, exist_ok=True)
    q = 92
    while True:
        im.save(out, "JPEG", quality=q, optimize=True)
        if out.stat().st_size < 1_900_000 or q <= 60:
            return out
        q -= 8


def _wrap(d, text: str, font, max_w: int) -> list[str]:
    lines, cur = [], ""
    for word in text.split():
        t = (cur + " " + word).strip()
        if cur and d.textbbox((0, 0), t, font=font)[2] > max_w:
            lines.append(cur)
            cur = word
        else:
            cur = t
    return lines + ([cur] if cur else [])


def title_words_for(brief: dict, title: str) -> str:
    tw = str((brief.get("thumbnail") or {}).get("title_words") or "").strip()
    if tw:
        return tw
    return " ".join(re.findall(r"[A-Za-z0-9']+", title)[:3])


def normalize(src: Path, dst: Path, lufs: float = -14.0) -> Path:
    """Even out the loudness of the finished sound (voice + effects) so every video plays at the same level."""
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-af", f"loudnorm=I={lufs}:TP=-1.5:LRA=11", "-ar", "48000",
                    "-c:a", "pcm_s16le", str(dst)], check=True, timeout=300)
    return dst
