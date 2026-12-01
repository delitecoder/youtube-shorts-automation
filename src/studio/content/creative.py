"""Storywriter brief: SEO, viral hooks, thumbnail and image prompts for one video.

The writing itself is done by the storywriter agent (Sonnet) with the prompt built here. This module
checks the agent's JSON before anything reaches the dashboard, so an over-long title or a missing
thumbnail prompt is caught early. Nothing here calls a paid model.
"""
from __future__ import annotations

import re

from studio.content.style import PHOTO_STYLES, STYLES, recipe

TITLE_MAX = 100
DESCRIPTION_MAX = 5000
TAGS_MAX_CHARS = 500
THUMB_MIN = 1                 # one thumbnail; the owner picks nothing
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


WORDS_PER_SECOND = 2.4      # measured for the free voice and a steady human pace; used to turn a time limit into a word budget


def word_budget(max_seconds: int) -> int:
    return int(max_seconds * WORDS_PER_SECOND)


def length_problem(brief: dict, max_seconds: int) -> str:
    """'' when the spoken script fits the time limit, else a sentence saying how much to cut."""
    words = sum(len(x.split()) for x in narration_lines(brief))
    budget = word_budget(max_seconds)
    if words <= budget:
        return ""
    return f"the script is {words} words, about {round(words / WORDS_PER_SECOND)} s; the limit is {max_seconds} s ({budget} words). Cut {words - budget} words."


def beats_of(brief: dict) -> list[dict]:
    """The spoken beats of a motion-graphics brief, in order. A long video has scenes (chapters) that each hold beats
    (one or two spoken lines with their own graphic); a short one has one beat per scene. The first beat of a scene carries its chapter."""
    out: list[dict] = []
    for sc in brief.get("scenes") or []:
        if not isinstance(sc, dict):
            continue
        beats = [b for b in (sc.get("beats") or []) if isinstance(b, dict)]
        if not beats:
            beats = [sc]
        for i, b in enumerate(beats):
            item = dict(b)
            if i == 0 and sc.get("chapter"):
                item["chapter"] = sc["chapter"]
            out.append(item)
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
        f"Style recipe (follow it in every scene): {recipe(style)['look']}. Rules: {'; '.join(recipe(style)['rules'])}.\n"
        "Make the images look designed, not generated: flat or simply shaded shapes, a small palette used the same way in every scene, ONE subject per scene,"
        " lots of clean empty space, the same line weight and the same light direction everywhere, characters as simple shapes without visible hands or detailed faces."
        " Never use hype words (hyper-detailed, 8k, masterpiece, cinematic, glowing, neon, intricate, epic) and never ask for text in a scene image.\n"
        f"Image size: end every image and background prompt with \"{size_phrase(format_)}\" and every thumbnail prompt with \"{size_phrase(format_, 'thumbnail')}\"\n"
        f"Owner feedback to apply:\n{notes}\n"
        f"What the channel's own YouTube data says (use it, do not contradict it):\n{data}\n"
        "Plan the whole video first, then write one detailed card per scene. Images are made in Google's Nano Banana"
        " (Gemini image model) from plain-English paragraphs, and scenes 2 and on use scene 1 as the reference image.\n"
        "Return JSON with: seo {title_options (3, each <=100 chars), description, tags, hashtags}; hooks (2); narration (the full script);"
        " storyboard (one entry per scene: scene, time, purpose, dialogue); visual_plan {concept (one sentence), arc (the mood of each scene, one entry per scene),"
        " style {medium, lighting, line, texture, detail}, palette (3 to 5 of {name, hex #RRGGBB}), recurring (characters or objects in several scenes:"
        " {name, description}, the description is copied word for word into every prompt that uses it), composition (rules for the frame: subject"
        " placement, keep the top 12% and bottom 18% of a vertical frame free for YouTube's interface), style_anchor (one sentence of at least 20 characters"
        " that starts every scene prompt)}; scenes (one per storyboard scene: n, time, purpose, narration, shot (framing, subject position, foreground,"
        " middle, background, action, props), motion (one of zoom_in, zoom_out, pan_left, pan_right, chosen to suit the composition), continuity"
        " (names from recurring used in this scene), prompt (60 to 300 words: style_anchor, then subject, composition, background, lighting, palette colours by name"
        " and hex, level of detail; no words or text in the picture), avoid (one line: no text, no watermark, no extra limbs, no logos, no stock look));"
        " thumbnail {prompt (60 to 300 words, picture only with one focal point readable at phone size and room for the title words), title_words (1 to 3 words the app will add), why}."
        " Exactly one thumbnail. Facts must come from verified research. No invented numbers. No filler phrases."
    )


# ---------- brief v3: a planned video (visual_plan), one detailed card per scene, one thumbnail
MOTIONS = ("zoom_in", "zoom_out", "pan_left", "pan_right")
PROMPT_WORDS = (60, 300)
THUMB_WORDS = (60, 300)
HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
QUOTED = re.compile(r"[\"\u201c][^\"\u201d]{1,60}[\"\u201d]")
ANCHOR_MIN_CHARS = 20
# Words that make an image look machine-made: hype adjectives, render-engine names, glow, bokeh, fingers and skin close-ups.
AI_LOOK = ("hyper-realistic", "hyperrealistic", "photorealistic", "photo-realistic", "8k", "4k", "ultra detailed", "ultra-detailed",
           "highly detailed", "intricate", "masterpiece", "trending on artstation", "artstation", "octane render", "unreal engine",
           "cinematic lighting", "dramatic lighting", "volumetric", "bokeh", "lens flare", "glowing", "neon", "epic", "stunning",
           "fingers", "realistic human", "close-up of a face", "skin texture")
MIN_PALETTE_HEX_IN_PROMPT = 2


def _words(text: str) -> int:
    return len(str(text).split())


def motion_for(scene: dict | None, index: int) -> str:
    """The camera move for a scene: the planned one if valid, else a rotation so neighbours never move alike."""
    m = (scene or {}).get("motion")
    if m in MOTIONS:
        return m
    return ("zoom_in", "pan_right", "zoom_out", "pan_left")[index % 4]


def scene_cards(brief: dict) -> list[dict]:
    """Scene cards from any brief: v3 scenes, or (old briefs) built from image_prompts and the storyboard."""
    if isinstance(brief.get("scenes"), list) and brief["scenes"] and isinstance(brief["scenes"][0], dict):
        return brief["scenes"]
    board = brief.get("storyboard") if isinstance(brief.get("storyboard"), list) else []
    cards = []
    for i, p in enumerate(brief.get("image_prompts") or []):
        sc = board[i] if i < len(board) and isinstance(board[i], dict) else {}
        cards.append({"n": i + 1, "time": sc.get("time", ""), "purpose": sc.get("purpose", ""), "narration": sc.get("dialogue", ""),
                      "shot": sc.get("visual", ""), "motion": motion_for(None, i), "continuity": [], "prompt": p, "avoid": ""})
    return cards


def ai_look_terms(prompt: str) -> list[str]:
    low = prompt.lower()
    return [t for t in AI_LOOK if re.search(r"(?<![a-z0-9])" + re.escape(t) + r"(?![a-z0-9])", low)]


def check_v3(brief: dict, style: str | None = None) -> list[str]:
    """Deterministic quality gates for a planned brief. No model needed."""
    p: list[str] = []
    vp = brief.get("visual_plan")
    if not isinstance(vp, dict):
        return ["visual_plan is missing: plan the whole video's look before writing scene prompts"]
    for key in ("concept", "composition"):
        if not str(vp.get(key) or "").strip():
            p.append(f"visual_plan.{key} is empty")
    if not isinstance(vp.get("arc"), list) or not vp.get("arc"):
        p.append("visual_plan.arc must list the mood of each scene")
    pal = vp.get("palette")
    if not isinstance(pal, list) or len(pal) < 3 or not all(isinstance(c, dict) and HEX.match(str(c.get("hex", ""))) and str(c.get("name", "")).strip() for c in pal):
        p.append("visual_plan.palette needs at least 3 named colours with #RRGGBB values")
    anchor = str(vp.get("style_anchor") or "").strip()
    if len(anchor) < ANCHOR_MIN_CHARS:
        p.append(f"visual_plan.style_anchor must be a sentence of at least {ANCHOR_MIN_CHARS} characters")
    recurring = {str(r.get("name", "")).strip(): str(r.get("description", "")).strip() for r in (vp.get("recurring") or []) if isinstance(r, dict)}
    scenes = brief.get("scenes")
    if not isinstance(scenes, list) or not scenes:
        return p + ["scenes must list one card per scene"]
    board = brief.get("storyboard")
    if isinstance(board, list) and board and len(board) != len(scenes):
        p.append(f"{len(scenes)} scene cards but {len(board)} storyboard scenes: they must match")
    if isinstance(vp.get("arc"), list) and vp["arc"] and len(vp["arc"]) != len(scenes):
        p.append(f"visual_plan.arc has {len(vp['arc'])} moods for {len(scenes)} scenes")
    for i, sc in enumerate(scenes, start=1):
        if not isinstance(sc, dict):
            p.append(f"scene {i}: must be an object")
            continue
        prompt = str(sc.get("prompt") or "")
        w = _words(prompt)
        if not PROMPT_WORDS[0] <= w <= PROMPT_WORDS[1]:
            p.append(f"scene {i}: prompt is {w} words; write {PROMPT_WORDS[0]} to {PROMPT_WORDS[1]} with subject, composition, background, lighting and colours")
        if anchor and anchor.lower() not in prompt.lower():
            p.append(f"scene {i}: prompt must contain the style_anchor sentence word for word")
        if QUOTED.search(prompt):
            p.append(f"scene {i}: no quoted text in a scene image prompt (scene images carry no words)")
        hexes = {h.lower() for h in re.findall(r"#[0-9a-fA-F]{6}", prompt)}
        want = {str(c.get("hex", "")).lower() for c in (vp.get("palette") or []) if isinstance(c, dict)}
        if len(hexes & want) < min(MIN_PALETTE_HEX_IN_PROMPT, len(want)):
            p.append(f"scene {i}: name at least {MIN_PALETTE_HEX_IN_PROMPT} colours from the palette with their #RRGGBB values so every scene matches")
        if style not in PHOTO_STYLES:
            tells = ai_look_terms(prompt)
            if tells:
                p.append(f"scene {i}: remove words that make images look machine-made: {', '.join(tells)}")
        if sc.get("motion") not in MOTIONS:
            p.append(f"scene {i}: motion must be one of {', '.join(MOTIONS)}")
        for field in ("narration", "shot", "avoid"):
            if not str(sc.get(field) or "").strip():
                p.append(f"scene {i}: {field} is empty")
        for name in sc.get("continuity") or []:
            desc = recurring.get(str(name))
            if desc is None:
                p.append(f"scene {i}: continuity names '{name}' which is not in visual_plan.recurring")
            elif desc.lower() not in prompt.lower():
                p.append(f"scene {i}: prompt must repeat the description of '{name}' word for word")
    th = brief.get("thumbnail")
    if not isinstance(th, dict):
        p.append("thumbnail must be one object with prompt and title_words")
    else:
        tw = _words(th.get("prompt") or "")
        if not THUMB_WORDS[0] <= tw <= THUMB_WORDS[1]:
            p.append(f"thumbnail prompt is {tw} words; write {THUMB_WORDS[0]} to {THUMB_WORDS[1]}")
        if QUOTED.search(str(th.get("prompt") or "")):
            p.append("thumbnail prompt must be a picture only; the app adds the title words")
        if style not in PHOTO_STYLES and ai_look_terms(str(th.get("prompt") or "")):
            p.append("thumbnail prompt: remove words that make images look machine-made: " + ", ".join(ai_look_terms(str(th.get("prompt") or ""))))
        words = str(th.get("title_words") or "").split()
        if not 1 <= len(words) <= 3:
            p.append("thumbnail.title_words must be 1 to 3 words")
    if isinstance(brief.get("thumbnail_prompts"), list) and len(brief["thumbnail_prompts"]) > 1:
        p.append("one thumbnail only: remove the extra thumbnail prompts")
    return p


def finalize(brief: dict) -> dict:
    """Add the pixel size to every prompt and keep the old fields (image_prompts, thumbnail_prompts) in step with the cards."""
    out = add_size(brief)
    fmt = out.get("format", "short")
    if out.get("visual_mode") == "graphics":                 # no pictures to prompt for: nothing to size or sync
        out["image_prompts"], out["thumbnail_prompts"], out["background_prompts"] = [], [], []
        return out
    if isinstance(out.get("scenes"), list) and out["scenes"]:
        scenes = []
        for sc in out["scenes"]:
            sc = dict(sc)
            if isinstance(sc.get("prompt"), str) and not SIZE_MARK.search(sc["prompt"]):
                sc["prompt"] = f"{sc['prompt'].rstrip('. ')}. {size_phrase(fmt, 'image')}"
            scenes.append(sc)
        out["scenes"] = scenes
        out["image_prompts"] = [sc.get("prompt", "") for sc in scenes]
    if isinstance(out.get("thumbnail"), dict):
        th = dict(out["thumbnail"])
        if isinstance(th.get("prompt"), str) and not SIZE_MARK.search(th["prompt"]):
            th["prompt"] = f"{th['prompt'].rstrip('. ')}. {size_phrase(fmt, 'thumbnail')}"
        out["thumbnail"] = th
        out["thumbnail_prompts"] = [th.get("prompt", "")]
        out["background_prompts"] = []
    return out


def check_brief(brief: dict, today_style: str, previous_style: str | None = None, require_v3: bool = False) -> list[str]:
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
    graphics_mode = brief.get("visual_mode") == "graphics"     # drawn as motion graphics: no picture prompts needed
    if not graphics_mode and len(brief.get("thumbnail_prompts") or []) < THUMB_MIN and not isinstance(brief.get("thumbnail"), dict):
        problems.append(f"need a thumbnail prompt")
    if graphics_mode:
        from studio.content import graphics
        problems += graphics.problems(brief)
    elif require_v3 or isinstance(brief.get("visual_plan"), dict):
        problems += check_v3(brief, today_style)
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
