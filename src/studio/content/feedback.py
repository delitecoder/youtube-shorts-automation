"""Owner feedback (Drive feedback/*.json) becomes learnings and notes for the next brief."""
from __future__ import annotations

RATINGS = {"5", "3", "1"}


def learnings_from_feedback(items: list[dict]) -> list[dict]:
    """One learning per feedback item with text, oldest first. Rating is kept only if it is 1, 3 or 5."""
    out = []
    for f in sorted(items, key=lambda x: str(x.get("at", ""))):
        text = (f.get("text") or "").strip()
        if not text:
            continue
        rating = str(f.get("rating", ""))[:1]
        out.append({
            "video": f.get("video", ""),
            "video_id": f.get("video_id", ""),
            "rating": int(rating) if rating in RATINGS else None,
            "change": text,
            "at": f.get("at", ""),
        })
    return out


def brief_notes(learnings: list[dict], limit: int = 5) -> list[str]:
    """Most recent owner notes to attach to the next storywriter/creative brief."""
    return [l["change"] for l in learnings[-limit:]]
