"""Dashboard settings (Drive settings.json). Switches are Default or Automatic; the rest are validated values.

The dashboard can only NARROW the Claude run window: the scheduled task fires hourly from 06:00 to 22:00 IST,
so run_from/run_to must stay inside that. Widening it needs the scheduled task itself changed.
"""
from __future__ import annotations

import re
from datetime import datetime

DEFAULTS: dict = {
    "replies": "default", "delete": "default", "voice": "record", "visual_mode": "graphics", "poll_minutes": 5,
    "reminder_slot": "10:00", "reminder_hours_before": 5, "owner_email": "",
    "run_from": 6, "run_to": 22, "run_weekdays_only": False,
    "default_format": "short", "short_max_s": 60, "publish_time": "19:30", "category_id": "28",
    "default_tags": "", "description_footer": "",
}
CHOICES = {
    "replies": {"default", "automatic"},
    "delete": {"default", "automatic"},
    # record = owner records in the app; auto = free offline voice (Kokoro) made by the pipeline
    "voice": {"record", "auto"},
    # graphics = motion graphics drawn from the script (no pictures needed); images = the owner's pictures with slow camera moves
    "visual_mode": {"graphics", "images"},
    "poll_minutes": {1, 5, 15},
    "default_format": {"short", "long"},
}
LEGACY = {("voice", "browser"): "auto"}   # browser speech cannot be saved to a file; mapped to auto
HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
RUN_MIN, RUN_MAX = 6, 22               # the scheduled task's own limits (IST)
MAX_TEXT = 2000


def _check(key: str, value):
    if key in CHOICES:
        value = LEGACY.get((key, value), value)
        if value not in CHOICES[key]:
            raise ValueError(f"settings.{key}={value!r} is not one of {sorted(CHOICES[key], key=str)}")
    elif key in ("reminder_slot", "publish_time"):
        if not isinstance(value, str) or not HHMM.match(value):
            raise ValueError(f"settings.{key} must be HH:MM (24 hour), got {value!r}")
    elif key == "reminder_hours_before":
        if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 24:
            raise ValueError("settings.reminder_hours_before must be a whole number from 1 to 24")
    elif key == "owner_email":
        if value != "" and not (isinstance(value, str) and EMAIL.match(value)):
            raise ValueError("settings.owner_email must be an email address")
    elif key in ("run_from", "run_to"):
        if isinstance(value, bool) or not isinstance(value, int) or not RUN_MIN <= value <= RUN_MAX:
            raise ValueError(f"settings.{key} must be a whole hour from {RUN_MIN} to {RUN_MAX}")
    elif key == "short_max_s":
        if isinstance(value, bool) or not isinstance(value, int) or not 20 <= value <= 180:
            raise ValueError("settings.short_max_s must be a whole number of seconds from 20 to 180")
    elif key == "run_weekdays_only":
        if not isinstance(value, bool):
            raise ValueError("settings.run_weekdays_only must be true or false")
    elif key == "category_id":
        if not (isinstance(value, str) and value.isdigit() and len(value) <= 3):
            raise ValueError("settings.category_id must be a YouTube category number, e.g. 28")
    elif key in ("default_tags", "description_footer"):
        if not isinstance(value, str) or len(value) > MAX_TEXT:
            raise ValueError(f"settings.{key} must be text up to {MAX_TEXT} characters")
    return value


def load(raw: dict | None) -> dict:
    """Merge saved settings over defaults. Unknown keys are dropped; invalid values are an error."""
    merged = dict(DEFAULTS)
    for key, value in (raw or {}).items():
        if key in DEFAULTS:
            merged[key] = _check(key, value)
    if merged["run_from"] >= merged["run_to"]:
        raise ValueError("settings.run_from must be earlier than settings.run_to")
    return merged


def is_automatic(settings: dict, key: str) -> bool:
    return settings.get(key) == "automatic"


def in_run_window(settings: dict, now: datetime) -> bool:
    """True when Claude should work at `now` (an aware datetime in IST). Runs outside the window stop at once."""
    if settings.get("run_weekdays_only") and now.weekday() >= 5:
        return False
    return settings["run_from"] <= now.hour < settings["run_to"]
