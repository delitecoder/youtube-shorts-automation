"""Storywriter brief: SEO, viral hooks, thumbnail and image prompts for one video.

The writing itself is done by the storywriter agent (Sonnet) with the prompt built here. This module
checks the agent's JSON before anything reaches the dashboard, so an over-long title or a missing
thumbnail prompt is caught early. Nothing here calls a paid model.
"""
from __future__ import annotations

import re

from studio.content.style import STYLES

TITLE_MAX = 100
DESCRIPTION_MAX = 5000
TAGS_MAX_CHARS = 500
THUMB_MIN = 3
IMAGE_PROMPTS_MIN = 1
BANNED = ("as an ai", "in today's fast-paced", "unlock the power", "game-changer", "dive into")


# Image sizes in pixels (width, height). Shorts are vertical; long videos are widescreen. Thumbnails follow
# studio/video/thumbnail.py (long 1280x720, Short 1080x1920).
SIZES = {"short": {"image": (1080, 1920), "thumbnail": (1080, 1920)},
         "long": {"image": (1920, 1080), "thumbnail": (1280, 720)}}
SIZE_MARK = re.compile(r"\b(9:16|16:9)\b")


def size_phrase(format_: str, kind: str = "image") -> str:
    w, h = SIZES.get(format_, SIZES["short"])[kind]
    return f"{'Vertical 9:16' if h > w else 'Widescreen 16:9'}, {w} by {h} pixels."


def add_size(brief: dict) -> dict:
    """End every image, background and thumbnail prompt with its size, unless it already names a shape."""
    fmt = brief.get("format", "short")
    out = dict(brief)
    for key, kind in (("image_prompts", "image"), ("background_prompts", "image"), ("thumbnail_prompts", "thumbnail")):
        items = brief.get(key)
        if isinstance(items, list):
            out[key] = [p if (not isinstance(p, str) or SIZE_MARK.search(p)) else f"{p.rstrip('. ')}. {size_phrase(fmt, kind)}" for p in items]
    return out


def narration_lines(brief: dict) -> list[str]:
    """The spoken lines of a brief, whatever shape the writer used: a list of lines, one block of text,
    or scene dialogue in the storyboard. Always returns a clean list of non-empty strings."""
    n = brief.get("narration")
    if isinstance(n, list):
        lines = [str(x).strip() for x in n]
    elif isinstance(n, str) and n.strip():
        lines = [x.strip() for x in re.split(r"(?<=[.!?])\s+|\n\s*\n", n.strip())]
    else:
        lines = [str(sc.get("dialogue") or sc.get("narration") or "").strip()
                 for sc in (brief.get("storyboard") or brief.get("scenes") or []) if isinstance(sc, dict)]
    return [x for x in lines if x]


def insight_notes(dashboard: dict | None, audit: dict | None, limit: int = 8) -> list[str]:
    """What the channel's real data says, as short lines for the storywriter. Unknown stays unknown."""
    notes: list[str] = []
    for line in (dashboard or {}).get("findings", []):
        if not line.startswith("Not enough data"):
            notes.append(line)
    a = audit or {}
    terms = (a.get("search_terms") or [])[:5]
    if terms:
        notes.append("Viewers find the channel by searching: " + ", ".join(t["term"] if isinstance(t, dict) else str(t) for t in terms) + ".")
    tags = (a.get("hashtags") or [])[:5]
    if tags:
        notes.append("Hashtags on the channel's best videos: " + ", ".join(tags) + ".")
    nxt = (a.get("suggested_next_to") or [])[:3]
    if nxt:
        notes.append("YouTube suggests the channel next to: " + "; ".join(t["title"] for t in nxt) + ".")
    return notes[:limit]


def build_prompt(title: str, content: str, style: str, owner_notes: list[str], format_: str = "short",
                 insights: list[str] | None = None) -> str:
    notes = "\n".join(f"- {n}" for n in owner_notes) or "- none yet"
    data = "\n".join(f"- {n}" for n in (insights or [])) or "- not enough channel data yet"
    return (
        f"Format: {format_} (English only). Owner title idea: {title}\n"
        f"Owner content: {content}\n"
        f"Visual style for this video: {style} (do not use any other style family)\n"
        f"Image size: end every image and background prompt with \"{size_phrase(format_)}\" and every thumbnail prompt with \"{size_phrase(format_, 'thumbnail')}\"\n"
        f"Owner feedback to apply:\n{notes}\n"
        f"What the channel's own YouTube data says (use it, do not contradict it):\n{data}\n"
        "Return JSON with: seo {title_options (3, each <=100 chars), description, tags, hashtags},"
        " hooks (3 viral openings, first 2 seconds), thumbnail_prompts (3 image prompts, each with"
        " a different composition), image_prompts (one per scene), background_prompts (1-3)."
        " Facts must come from verified research. No invented numbers. No filler phrases."
    )


def check_brief(brief: dict, today_style: str, previous_style: str | None = None) -> list[str]:
    """Return a list of problems (empty = the brief is usable)."""
    problems: list[str] = []
    seo = brief.get("seo") or {}
    titles = seo.get("title_options") or []
    if len(titles) < 1:
        problems.append("seo.title_options is empty")
    for t in titles:
        if not (0 < len(t) <= TITLE_MAX):
            problems.append(f"title over {TITLE_MAX} characters: {t[:30]}...")
    desc = seo.get("description") or ""
    if len(desc) > DESCRIPTION_MAX:
        problems.append("description too long")
    tags_len = sum(len(t) + 1 for t in seo.get("tags") or [])
    if tags_len > TAGS_MAX_CHARS:
        problems.append(f"tags exceed {TAGS_MAX_CHARS} characters")
    if format_hint(brief) == "short" and "#Shorts" not in (seo.get("hashtags") or []):
        problems.append("Shorts need #Shorts in hashtags")
    if len(brief.get("thumbnail_prompts") or []) < THUMB_MIN:
        problems.append(f"need at least {THUMB_MIN} thumbnail prompts")
    nar = brief.get("narration")
    if nar is not None and not (isinstance(nar, str) or (isinstance(nar, list) and all(isinstance(x, str) for x in nar))):
        problems.append("narration must be text or a list of lines")
    if len(brief.get("hooks") or []) < 1:
        problems.append("need at least one viral hook")
    if today_style not in STYLES:
        problems.append(f"unknown style {today_style!r}")
    if previous_style is not None and today_style == previous_style:
        problems.append("style repeats the previous day")
    text = " ".join([desc, *titles, *(brief.get("hooks") or [])]).lower()
    for phrase in BANNED:
        if phrase in text:
            problems.append(f"filler phrase found: {phrase!r}")
    return problems


def format_hint(brief: dict) -> str:
    return brief.get("format", "short")
