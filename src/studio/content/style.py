"""Daily style choice: never the previous day's style, never an earlier style.

Explainers look best, and least "AI-generated", in deliberate illustrated styles: flat colour, a small palette, simple shapes and
space around one subject. Photographic and 3D looks are where image models show their tells (plastic skin, melted hands, glow,
clutter), so they are opt-in. Every style has a recipe the writer must follow so all scenes share one system.

The list is finite. When every allowed style has been used, pick_style raises instead of repeating, so new styles must be
added by the owner (rules.md section 11.7).
"""
from __future__ import annotations

import hashlib
from datetime import date

PHOTO_STYLES = frozenset({"realistic_photo", "original_footage", "3d_render", "film_grain_documentary"})

# style -> what the image is made of, how it is composed, and what never to put in it
RECIPES: dict[str, dict] = {
    "flat_vector_editorial": {
        "look": "flat vector editorial illustration, solid colour shapes with crisp edges, no gradients, no outlines thinner than the rest, one light source implied by a single shadow shape",
        "rules": ["three to five flat colours from the palette", "one subject, large, in the middle third", "plenty of empty background"]},
    "paper_cutout": {
        "look": "layered paper cut-out collage, flat coloured paper shapes with small soft drop shadows between layers, visible paper grain",
        "rules": ["each element is one flat shape", "two to four layers of depth only", "edges slightly imperfect like scissor cuts"]},
    "whiteboard_sketch": {
        "look": "marker drawing on a clean white board, confident single-weight black strokes with one or two accent colours filled loosely",
        "rules": ["simple icons and arrows, no shading", "hand-drawn but tidy", "lots of white space"]},
    "pixel_art": {
        "look": "clean pixel art, limited palette, hard pixel edges, no anti-aliasing blur, consistent pixel size across the whole image",
        "rules": ["chunky readable shapes", "no dithering noise", "dark flat background"]},
    "isometric_illustration": {
        "look": "isometric technical illustration, clean geometry at a 30 degree angle, flat colour faces with one lighter and one darker tone per object",
        "rules": ["one clear object or small scene", "uniform line weight", "no perspective distortion"]},
    "comic_panels": {
        "look": "bold comic-book illustration, thick uniform ink outlines, flat colour fills, halftone dots only in shadows",
        "rules": ["one panel, one moment", "no speech bubbles or lettering", "strong simple silhouette"]},
    "anime": {
        "look": "clean anime background-art style, flat cel shading, soft painted sky or gradient limited to the backdrop, no characters' close-up faces",
        "rules": ["environment or object as the subject", "calm composition with depth", "no characters' hands in view"]},
    "risograph_print": {
        "look": "two-colour risograph print, flat overprinted ink layers, slight misregistration, visible paper grain",
        "rules": ["use only the palette's two inks and their overlap", "bold simple shapes", "no fine detail"]},
    "blueprint_diagram": {
        "look": "technical blueprint diagram, white thin lines on deep blue, labelled-looking geometry without readable text, grid in the background",
        "rules": ["clean line work, one line weight", "symmetry and alignment", "no shading"]},
    "woodcut_linocut": {
        "look": "linocut print, carved black shapes with one flat accent colour, rough but deliberate edges, off-white paper",
        "rules": ["high contrast", "simple bold silhouettes", "no fine gradients"]},
    "sticker_collage": {
        "look": "die-cut sticker collage, flat colour objects with a thick white border and a faint shadow on a plain coloured background",
        "rules": ["three to five stickers at different sizes", "each sticker is one simple object", "plain background"]},
    "retro_poster": {
        "look": "mid-century travel-poster illustration, flat shapes, limited warm palette, subtle print texture",
        "rules": ["big simple shapes", "strong diagonal composition", "no lettering"]},
    # photographic / 3D looks: opt-in only
    "realistic_photo": {"look": "documentary-style photograph with ordinary natural light and real-world imperfections", "rules": ["no close-ups of people", "no hands in view"]},
    "original_footage": {"look": "plain, steady footage frame, ordinary lighting, nothing staged", "rules": ["no close-ups of people"]},
    "3d_render": {"look": "clean matte 3D render, soft studio light, plain background, no glossy plastic", "rules": ["one object", "no characters"]},
    "film_grain_documentary": {"look": "35mm documentary frame with natural grain and muted colour", "rules": ["wide shots only", "no close-ups of people"]},
}
STYLES = tuple(sorted(k for k in RECIPES if k not in PHOTO_STYLES)) + tuple(sorted(PHOTO_STYLES))


class NoFreshStyle(RuntimeError):
    """Every allowed style has been used; the owner must add a new one."""


def allowed(allow_photo: bool = False) -> tuple[str, ...]:
    return STYLES if allow_photo else tuple(s for s in STYLES if s not in PHOTO_STYLES)


def recipe(style: str) -> dict:
    return RECIPES.get(style, RECIPES["flat_vector_editorial"])


def pick_style(day: date, history: list[tuple[date, str]], allow_photo: bool = False) -> str:
    pool = allowed(allow_photo)
    used = {s for _, s in history}
    previous = max(history, key=lambda h: h[0])[1] if history else None
    candidates = [s for s in pool if s not in used and s != previous]
    if not candidates:
        raise NoFreshStyle(f"all {len(pool)} styles used; add a new style before {day.isoformat()}")
    # deterministic per day so a re-run of the same day picks the same style
    seed = int(hashlib.sha256(day.isoformat().encode()).hexdigest(), 16)
    return candidates[seed % len(candidates)]
