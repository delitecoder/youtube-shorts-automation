"""Owner feedback (Drive feedback/*.json) becomes learnings and notes for the next brief."""
from __future__ import annotations

RATINGS = {"5", "3", "1"}


RATING_NOTE = {"5": "Keep this style", "3": "It's fine", "1": "Change the style"}


def learnings_from_feedback(items: list[dict], existing: list[dict] | None = None) -> list[dict]:
    """One learning per feedback item, oldest first. A rating alone is a learning too (its plain meaning).
    `applied` is carried over from the learnings already saved, so it is never lost when this is rebuilt."""
    applied = {(e.get("video_id", ""), e.get("at", "")) for e in (existing or []) if e.get("applied")}
    out = []
    for f in sorted(items, key=lambda x: str(x.get("at", ""))):
        rating = str(f.get("rating", ""))[:1]
        text = (f.get("text") or "").strip() or RATING_NOTE.get(rating, "")
        if not text:
            continue
        out.append({
            "video": f.get("video", ""),
            "video_id": f.get("video_id", ""),
            "rating": int(rating) if rating in RATINGS else None,
            "change": text,
            "at": f.get("at", ""),
            "applied": (f.get("video_id", ""), f.get("at", "")) in applied,
        })
    return out


def mark_applied(learnings: list[dict]) -> list[dict]:
    """A brief has consumed every saved learning."""
    return [{**l, "applied": True} for l in learnings]


def brief_notes(learnings: list[dict], limit: int = 5) -> list[str]:
    """Most recent owner notes to attach to the next storywriter/creative brief."""
    return [l["change"] for l in learnings[-limit:]]
