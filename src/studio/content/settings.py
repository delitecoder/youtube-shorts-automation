"""Dashboard settings (Drive settings.json). Every automation switch is Default or Automatic."""
from __future__ import annotations

DEFAULTS: dict = {"replies": "default", "delete": "default", "voice": "record", "poll_minutes": 5}
CHOICES = {
    "replies": {"default", "automatic"},
    "delete": {"default", "automatic"},
    "voice": {"record", "browser"},
    "poll_minutes": {1, 5, 15},
}


def load(raw: dict | None) -> dict:
    """Merge saved settings over defaults. Unknown keys are dropped; invalid values are an error."""
    merged = dict(DEFAULTS)
    for key, value in (raw or {}).items():
        if key not in DEFAULTS:
            continue
        if value not in CHOICES[key]:
            raise ValueError(f"settings.{key}={value!r} is not one of {sorted(CHOICES[key], key=str)}")
        merged[key] = value
    return merged


def is_automatic(settings: dict, key: str) -> bool:
    return settings.get(key) == "automatic"
