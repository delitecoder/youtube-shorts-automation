"""30-day archive: notify the owner once; delete only when the owner set delete to Automatic."""
from __future__ import annotations

from datetime import datetime, timedelta

from studio.content.settings import is_automatic

ARCHIVE_AFTER = timedelta(days=30)


def archive_actions(videos: list[dict], now: datetime, settings: dict, notified: set[str]) -> list[dict]:
    """videos: [{"id", "name", "uploaded_at" (aware datetime)}]. Returns actions; never deletes by default."""
    actions = []
    for v in videos:
        if now - v["uploaded_at"] < ARCHIVE_AFTER:
            continue
        if v["id"] not in notified:
            actions.append({"action": "notify", "id": v["id"], "name": v["name"]})
        if is_automatic(settings, "delete"):
            actions.append({"action": "delete", "id": v["id"], "name": v["name"]})
    return actions
