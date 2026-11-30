"""Daily style choice: never the previous day's style, never an earlier style.

The list is finite. When every style has been used, pick_style raises instead of repeating,
so new styles must be added by the owner (rules.md section 11.7).
"""
from __future__ import annotations

import hashlib
from datetime import date

STYLES = (
    "anime", "realistic_photo", "original_footage", "paper_cutout", "3d_render",
    "whiteboard_sketch", "pixel_art", "comic_panels", "isometric_illustration", "film_grain_documentary",
)


class NoFreshStyle(RuntimeError):
    """Every style has been used; the owner must add a new one."""


def pick_style(day: date, history: list[tuple[date, str]]) -> str:
    used = {s for _, s in history}
    previous = max(history, key=lambda h: h[0])[1] if history else None
    candidates = [s for s in STYLES if s not in used and s != previous]
    if not candidates:
        raise NoFreshStyle(f"all {len(STYLES)} styles used; add a new style before {day.isoformat()}")
    # deterministic per day so a re-run of the same day picks the same style
    seed = int(hashlib.sha256(day.isoformat().encode()).hexdigest(), 16)
    return candidates[seed % len(candidates)]
