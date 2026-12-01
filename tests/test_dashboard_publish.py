"""Dashboard publish click: Python rules and the browser copy must agree."""
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

from studio.content import publish_queue as pq
from studio.youtube.approval import dashboard as dash

ROOT = Path(__file__).resolve().parents[1]
JS = (ROOT / "web" / "publish.js").read_text(encoding="utf-8")
NOW = datetime(2026, 12, 1, 9, 0, tzinfo=timezone(timedelta(hours=5, minutes=30)))


def _item(**kw):
    base = dict(video_id="v", title="Good title", thumbnail="t1", tags=("a",),
                publish_at=NOW + timedelta(days=1), state="ready")
    base.update(kw)
    return pq.Item(**base)


def test_constants_match_browser_copy():
    assert re.search(rf"TITLE_MAX = {dash.TITLE_MAX}\b", JS)
    assert re.search(rf"TAGS_MAX_CHARS = {dash.TAGS_MAX_CHARS}\b", JS)


def test_state_names_match_browser_copy():
    for state in pq.STATES:
        assert f"{state}:" in JS or f'"{state}"' in JS, state


def test_good_request_passes_and_each_block_is_reported():
    assert dash.validate_publish_request(_item(), NOW) == []
    assert any("ready" in p for p in dash.validate_publish_request(_item(state="draft"), NOW))
    assert any("thumbnail" in p for p in dash.validate_publish_request(_item(thumbnail=""), NOW))
    assert any("past" in p for p in dash.validate_publish_request(_item(publish_at=NOW - timedelta(hours=1)), NOW))
    assert any("timezone" in p for p in dash.validate_publish_request(
        _item(publish_at=datetime(2026, 12, 3, 10, 0)), NOW))
    assert any("title over" in p for p in dash.validate_publish_request(_item(title="x" * 101), NOW))
    assert any("schedule" in p for p in dash.validate_publish_request(_item(publish_at=None), NOW))


def test_storywriter_prompt_names_the_keys_the_checker_reads():
    prompt = (ROOT / ".claude" / "agents" / "storywriter.md").read_text(encoding="utf-8")
    for key in ("title_options", "hooks", "hashtags", "#Shorts", "visual_plan", "style_anchor", "recurring", "scenes", "continuity", "thumbnail", "Nano Banana", "check_v3"):
        assert key in prompt, key
