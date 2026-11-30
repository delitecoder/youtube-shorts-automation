"""Comment replies. Drafts are made here; posting needs a YouTube write scope the dashboard does not have yet.

Default mode: the owner approves every reply, so the decision is always "draft".
Automatic mode: the decision is "post", but only the dashboard (owner's own token) may post, and only after
the write scope is added. This module never posts anything itself.
"""
from __future__ import annotations

from studio.content.settings import is_automatic

MAX_REPLY_CHARS = 500


def reply_decision(comment: dict, settings: dict) -> dict:
    text = (comment.get("text") or "").strip()
    if not text:
        return {"action": "skip", "reply": ""}
    reply = draft_reply(comment)
    action = "post" if is_automatic(settings, "replies") else "draft"
    return {"action": action, "reply": reply}


def draft_reply(comment: dict) -> str:
    name = (comment.get("author") or "").strip()
    greet = f"Thanks {name}!" if name else "Thanks for watching!"
    if "?" in (comment.get("text") or ""):
        body = " Good question. I will cover it in an upcoming video, so stay tuned."
    else:
        body = " Glad it helped. More soon."
    return (greet + body)[:MAX_REPLY_CHARS]
