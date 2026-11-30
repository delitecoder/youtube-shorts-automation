"""Publish queue: a video waits here until the owner clicks Publish in the dashboard.

States: draft -> ready -> publish_requested -> uploaded. Edits (title, description, tags, thumbnail,
schedule) are allowed until the video is uploaded. Only the owner's publish click moves a video to
publish_requested. Nothing in this module uploads; the upload step is separate and gated (rules.md §6).
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import datetime

STATES = ("draft", "ready", "publish_requested", "uploaded")
EDITABLE = {"draft", "ready", "publish_requested"}
MAX_TITLE = 100
MAX_TAGS_CHARS = 500


@dataclass(frozen=True)
class Item:
    video_id: str
    title: str = ""
    description: str = ""
    tags: tuple[str, ...] = ()
    thumbnail: str = ""          # Drive file id of the chosen thumbnail
    publish_at: datetime | None = None   # scheduled public time (tz-aware); None = not scheduled
    state: str = "draft"
    history: tuple[str, ...] = field(default_factory=tuple)


def edit(item: Item, **changes) -> Item:
    if item.state not in EDITABLE:
        raise ValueError(f"{item.video_id} is {item.state}; it cannot be edited")
    if "title" in changes and not (0 < len(changes["title"].strip()) <= MAX_TITLE):
        raise ValueError(f"title must be 1-{MAX_TITLE} characters")
    if "tags" in changes and sum(len(t) + 1 for t in changes["tags"]) > MAX_TAGS_CHARS:
        raise ValueError(f"tags exceed {MAX_TAGS_CHARS} characters")
    if "publish_at" in changes and changes["publish_at"] is not None:
        if changes["publish_at"].tzinfo is None:
            raise ValueError("publish_at must include a timezone")
    return replace(item, **changes)


def mark_ready(item: Item) -> Item:
    if item.state != "draft":
        raise ValueError(f"only a draft can be marked ready (is {item.state})")
    if not item.title or not item.thumbnail:
        raise ValueError("ready needs a title and a thumbnail")
    return _move(item, "ready")


def request_publish(item: Item, now: datetime) -> Item:
    """The owner's Publish click. Requires ready state and a schedule that is still in the future."""
    if item.state != "ready":
        raise ValueError(f"publish needs a ready video (is {item.state})")
    if item.publish_at is not None and item.publish_at <= now:
        raise ValueError("scheduled time is in the past; choose a later time")
    return _move(item, "publish_requested")


def cancel_publish(item: Item) -> Item:
    """Take a requested publish back to ready before the uploader runs."""
    if item.state != "publish_requested":
        raise ValueError(f"nothing to cancel (is {item.state})")
    return _move(item, "ready")


def mark_uploaded(item: Item) -> Item:
    """Set only by the uploader after a successful upload."""
    if item.state != "publish_requested":
        raise ValueError(f"only a requested publish can be uploaded (is {item.state})")
    return _move(item, "uploaded")


def _move(item: Item, state: str) -> Item:
    return replace(item, state=state, history=item.history + (f"{item.state}->{state}",))
