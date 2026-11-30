"""Dashboard publish click: the owner's approval path (rules.md section 6.1). Pure logic, no I/O.

The browser (web/publish.js) applies the same limits. tests/test_dashboard_publish.py checks that the two
agree, so the rules cannot drift apart.
"""
from __future__ import annotations

from datetime import datetime

from studio.content import publish_queue as pq

TITLE_MAX = pq.MAX_TITLE
TAGS_MAX_CHARS = pq.MAX_TAGS_CHARS


def validate_publish_request(item: pq.Item, now: datetime) -> list[str]:
    """Problems that block the click. An empty list means the upload may start."""
    problems: list[str] = []
    if item.state != "ready":
        problems.append(f"video must be ready (is {item.state})")
    if not item.title.strip():
        problems.append("title is empty")
    if len(item.title) > TITLE_MAX:
        problems.append(f"title over {TITLE_MAX} characters")
    if not item.thumbnail:
        problems.append("thumbnail is missing")
    if item.publish_at is None:
        problems.append("choose a schedule time")
    elif item.publish_at.tzinfo is None:
        problems.append("schedule needs a timezone")
    elif item.publish_at <= now:
        problems.append("scheduled time is in the past")
    if sum(len(t) + 1 for t in item.tags) > TAGS_MAX_CHARS:
        problems.append(f"tags exceed {TAGS_MAX_CHARS} characters")
    return problems
