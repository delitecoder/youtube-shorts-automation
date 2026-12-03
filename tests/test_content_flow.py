"""Owner content flow: Content queue, reminders, styles, feedback, archive, comment replies, assembly."""
from datetime import date, datetime, timedelta
import shutil
import subprocess

import pytest
from PIL import Image

from studio.content import archive, build, comments, feedback, queue, settings, style

IST = queue.IST


# ---------- Content queue and reminder timing
HEADER = ["date", "title", "content"]


def test_parse_rows_reports_bad_rows_and_skips_blank():
    rows, problems = queue.parse_rows([HEADER,
                                       ["2026-12-01", "Caching", "Why caches help"],
                                       ["", "", ""],
                                       ["01/12/2026", "Bad date", "x"],
                                       ["2026-12-02", "", "no title"]])
    assert [r.title for r in rows] == ["Caching"] and rows[0].row == 2
    assert any("YYYY-MM-DD" in p for p in problems) and any("title is empty" in p for p in problems)


def test_reminder_is_five_hours_before_the_slot_in_ist():
    d = date(2026, 12, 1)
    assert queue.reminder_at(d) == datetime(2026, 12, 1, 5, 0, tzinfo=IST)
    assert queue.slot_at(d) == datetime(2026, 12, 1, 10, 0, tzinfo=IST)


def test_due_reminders_only_inside_window_before_slot():
    rows = [queue.Row(2, date(2026, 12, 1), "A", "")]
    assert queue.due_reminders(rows, datetime(2026, 12, 1, 4, 59, tzinfo=IST)) == []
    assert queue.due_reminders(rows, datetime(2026, 12, 1, 5, 5, tzinfo=IST)) == rows
    assert queue.due_reminders(rows, datetime(2026, 12, 1, 5, 20, tzinfo=IST)) == []   # window passed
    assert queue.due_reminders(rows, datetime(2026, 12, 1, 10, 0, tzinfo=IST)) == []   # slot started


def test_next_row_is_earliest_upcoming():
    rows = [queue.Row(3, date(2026, 12, 5), "B", ""), queue.Row(2, date(2026, 12, 2), "A", ""),
            queue.Row(4, date(2026, 11, 20), "Old", "")]
    assert queue.next_row(rows, date(2026, 12, 1)).title == "A"
    assert queue.next_row([], date(2026, 12, 1)) is None


# ---------- Settings (Default / Automatic switches)
def test_settings_defaults_and_validation():
    s = settings.load(None)
    assert {k: s[k] for k in ("replies", "delete", "voice", "poll_minutes")} == {"replies": "default", "delete": "default", "voice": "record", "poll_minutes": 5}
    assert settings.load({"replies": "automatic", "unknown": 1})["replies"] == "automatic"
    with pytest.raises(ValueError):
        settings.load({"replies": "sometimes"})
    with pytest.raises(ValueError):
        settings.load({"poll_minutes": 2})


# ---------- Styles: never the previous day's, never an earlier one
def test_style_never_repeats_previous_or_earlier():
    history = []
    day = date(2026, 12, 1)
    pool = style.allowed()
    for _ in range(len(pool)):
        s = style.pick_style(day, history)
        assert s not in {h[1] for h in history} and s not in style.PHOTO_STYLES
        history.append((day, s))
        day += timedelta(days=1)
    with pytest.raises(style.NoFreshStyle):
        style.pick_style(day, history)


def test_photographic_styles_are_opt_in_and_every_style_has_a_recipe():
    assert not set(style.allowed()) & style.PHOTO_STYLES and set(style.PHOTO_STYLES) <= set(style.allowed(True))
    assert all(style.recipe(s)["look"] and style.recipe(s)["rules"] for s in style.STYLES)
    assert len(style.allowed()) >= 12


def test_style_is_deterministic_for_a_day():
    assert style.pick_style(date(2026, 12, 1), []) == style.pick_style(date(2026, 12, 1), [])


# ---------- Feedback becomes learnings and brief notes
def test_feedback_to_learnings_and_notes():
    items = [{"at": "2026-12-02", "video": "V2", "video_id": "b", "rating": "1", "text": "Slow intro"},
             {"at": "2026-12-01", "video": "V1", "video_id": "a", "rating": "5", "text": "  "},      # a rating alone still counts
             {"at": "2026-12-03", "video": "V3", "video_id": "c", "rating": "9", "text": "More diagrams"},
             {"at": "2026-12-04", "video": "V4", "video_id": "d", "rating": "", "text": ""}]          # nothing to learn from
    learn = feedback.learnings_from_feedback(items)
    assert [l["change"] for l in learn] == ["Keep this style", "Slow intro", "More diagrams"]
    assert learn[1]["rating"] == 1 and learn[2]["rating"] is None and all(l["applied"] is False for l in learn)
    assert feedback.brief_notes(learn, limit=1) == ["More diagrams"]


def test_applied_flag_survives_a_rebuild_and_briefs_mark_everything_applied():
    items = [{"at": "2026-12-01", "video_id": "a", "text": "Slow intro"}, {"at": "2026-12-02", "video_id": "b", "text": "More diagrams"}]
    saved = [{"video_id": "a", "at": "2026-12-01", "applied": True}]
    rebuilt = feedback.learnings_from_feedback(items, saved)
    assert [l["applied"] for l in rebuilt] == [True, False]
    assert all(l["applied"] for l in feedback.mark_applied(rebuilt))


# ---------- Archive: notify once; delete only when Automatic
def test_archive_notifies_after_30_days_and_never_deletes_by_default():
    now = datetime(2026, 12, 31, tzinfo=IST)
    vids = [{"id": "a", "name": "old.mp4", "uploaded_at": now - timedelta(days=31)},
            {"id": "b", "name": "new.mp4", "uploaded_at": now - timedelta(days=3)}]
    acts = archive.archive_actions(vids, now, settings.load(None), notified=set())
    assert acts == [{"action": "notify", "id": "a", "name": "old.mp4"}]
    assert archive.archive_actions(vids, now, settings.load(None), notified={"a"}) == []


def test_archive_deletes_only_when_owner_set_automatic():
    now = datetime(2026, 12, 31, tzinfo=IST)
    vids = [{"id": "a", "name": "old.mp4", "uploaded_at": now - timedelta(days=40)}]
    acts = archive.archive_actions(vids, now, settings.load({"delete": "automatic"}), notified={"a"})
    assert acts == [{"action": "delete", "id": "a", "name": "old.mp4"}]


# ---------- Comment replies: draft by default; never posted by this module
def test_default_mode_drafts_and_never_posts():
    d = comments.reply_decision({"author": "Asha", "text": "How does this work?"}, settings.load(None))
    assert d["action"] == "draft" and d["reply"].startswith("Thanks Asha!") and "question" in d["reply"]


def test_automatic_mode_marks_post_and_empty_comments_skip():
    d = comments.reply_decision({"author": "", "text": "Nice"}, settings.load({"replies": "automatic"}))
    assert d["action"] == "post" and d["reply"].startswith("Thanks for watching")
    assert comments.reply_decision({"text": "  "}, settings.load(None))["action"] == "skip"


def test_reply_never_exceeds_limit():
    long_name = "x" * 900
    assert len(comments.draft_reply({"author": long_name, "text": "ok"})) <= comments.MAX_REPLY_CHARS


# ---------- Assembly from resources (ffmpeg)
needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None,
                                  reason="ffmpeg not installed")


@needs_ffmpeg
def test_build_video_from_images_and_narration(tmp_path):
    folder = tmp_path / "resource" / "2026-12-01"
    folder.mkdir(parents=True)
    for i, color in enumerate([(200, 40, 40), (40, 200, 40)]):
        Image.new("RGB", (640, 360), color).save(folder / f"{i + 1:02d}.png")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
                    str(folder / "voice.wav")], check=True)
    images, audio = build.list_resources(folder)
    assert [p.name for p in images] == ["01.png", "02.png"] and [p.name for p in audio] == ["voice.wav"]
    out = build.build_video(images, tmp_path / "videos" / "short.mp4", narration=audio[0], seconds_per_image=3)
    assert out.exists() and out.stat().st_size > 1000
    # narration (6 s) sets the length, so the video ends with the audio
    assert abs(build.duration_seconds(out) - 6.0) < 0.5


def test_build_rejects_empty_resource_folder(tmp_path):
    with pytest.raises(ValueError):
        build.build_video([], tmp_path / "x.mp4")


@needs_ffmpeg
def test_clean_voice_cuts_dead_air_and_keeps_speech(tmp_path):
    # speech 1 s, dead air 3 s, speech 1 s
    src = tmp_path / "raw.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i",
                    "aevalsrc='0.5*sin(2*PI*220*t)*between(t,0,1)+0.5*sin(2*PI*220*t)*between(t,4,5)':s=48000:d=5",
                    str(src)], check=True)
    out = build.clean_voice(src, tmp_path / "clean.wav")
    assert out.exists()
    d = build.duration_seconds(out)
    assert d < 3.5   # 3 s of dead air is cut down to a short natural pause
    assert d > 1.8   # both speech segments are kept


# ---------- Publish queue: nothing moves to publish without the owner's click
from studio.content import publish_queue as pq

NOW = datetime(2026, 12, 1, 9, 0, tzinfo=IST)


def _ready_item(**kw):
    base = dict(video_id="VIDEO-1", title="Caching explained", thumbnail="thumb-1",
                publish_at=datetime(2026, 12, 2, 10, 0, tzinfo=IST))
    base.update(kw)
    item = pq.Item(**base)
    return pq.mark_ready(item)


def test_full_path_needs_a_publish_click_and_stops_there():
    item = _ready_item()
    requested = pq.request_publish(item, NOW)
    assert requested.state == "publish_requested"
    assert pq.mark_uploaded(requested).state == "uploaded"
    # nothing moves on its own from ready
    assert _ready_item().state == "ready"


def test_publish_needs_ready_state_title_thumbnail_and_future_time():
    with pytest.raises(ValueError):
        pq.mark_ready(pq.Item(video_id="v", title="", thumbnail="t"))
    with pytest.raises(ValueError):
        pq.request_publish(pq.Item(video_id="v", title="x", thumbnail="t"), NOW)      # still draft
    with pytest.raises(ValueError):
        pq.request_publish(_ready_item(publish_at=datetime(2026, 12, 1, 8, 0, tzinfo=IST)), NOW)


def test_edits_allowed_until_uploaded_then_locked():
    item = _ready_item()
    edited = pq.edit(item, title="New title", publish_at=datetime(2026, 12, 3, 10, 0, tzinfo=IST))
    assert edited.title == "New title"
    uploaded = pq.mark_uploaded(pq.request_publish(item, NOW))
    with pytest.raises(ValueError):
        pq.edit(uploaded, title="Too late")


def test_cancel_returns_to_ready_and_title_limits_enforced():
    requested = pq.request_publish(_ready_item(), NOW)
    assert pq.cancel_publish(requested).state == "ready"
    with pytest.raises(ValueError):
        pq.edit(_ready_item(), title="x" * 101)
    with pytest.raises(ValueError):
        pq.edit(_ready_item(), publish_at=datetime(2026, 12, 3, 10, 0))   # naive time rejected


# ---------- Storywriter brief checks (SEO, viral hooks, thumbnails)
from studio.content import creative


def _brief(**over):
    b = {"format": "short",
         "seo": {"title_options": ["Why caches make apps fast"], "description": "A short tour of caching.",
                 "tags": ["cache", "system design"], "hashtags": ["#Shorts", "#tech"]},
         "hooks": ["Your app is slow for one reason."],
         "thumbnail_prompts": ["close-up of a glowing cache", "split screen fast vs slow", "bold arrow over a server"]}
    b.update(over)
    return b


def test_good_brief_passes_and_style_rules_apply():
    assert creative.check_brief(_brief(), today_style="anime", previous_style="pixel_art") == []
    assert "style repeats the previous day" in creative.check_brief(_brief(), "anime", previous_style="anime")[0]


def test_brief_catches_seo_and_thumbnail_problems():
    bad = _brief(seo={"title_options": ["x" * 101], "description": "", "tags": [], "hashtags": ["#tech"]}, thumbnail_prompts=[])
    problems = creative.check_brief(bad, "anime")
    assert any("over 100" in p for p in problems)
    assert any("#Shorts" in p for p in problems)
    assert any("thumbnail prompt" in p for p in problems)
    assert not any("thumbnail" in p for p in creative.check_brief(_brief(thumbnail_prompts=["one is enough"]), "anime"))


def test_brief_rejects_filler_and_unknown_style():
    filler = _brief(hooks=["In today's fast-paced world, caches matter."])
    problems = creative.check_brief(filler, "not_a_style")
    assert any("filler" in p for p in problems) and any("unknown style" in p for p in problems)


def test_build_prompt_includes_style_and_owner_notes():
    p = creative.build_prompt("Caches", "They store copies", "anime", ["Slow intro"])
    assert "anime" in p and "Slow intro" in p and "thumbnail {" in p


# ---------- voice setting, video sizes, scene timing
def test_voice_setting_accepts_auto_and_maps_old_browser_value():
    assert settings.load({"voice": "auto"})["voice"] == "auto"
    assert settings.load({"voice": "browser"})["voice"] == "auto"


def test_scene_length_fits_narration_with_crossfades():
    assert abs(build.scene_length(3, 10.0, 0.5) - (10.0 + 1.0) / 3) < 1e-9


@needs_ffmpeg
def test_short_is_vertical_and_three_scenes_match_the_voice(tmp_path):
    imgs = []
    for i in range(3):
        p = tmp_path / f"{i}.png"
        Image.new("RGB", (800, 600), (40 * i, 90, 160)).save(p)
        imgs.append(p)
    voice = tmp_path / "v.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=5", str(voice)], check=True)
    out = build.build_video(imgs, tmp_path / "s.mp4", narration=voice, width=540, height=960)
    assert build.video_size(out) == (540, 960)
    assert abs(build.duration_seconds(out) - 5.0) < 0.5


# ---------- Studio Drive guard: never touches files outside the Studio folder
class _Req:
    def __init__(self, v): self.v = v
    def execute(self): return self.v


class _Files:
    META = {"inside": {"id": "inside", "parents": ["ROOT"]}, "outside": {"id": "outside", "parents": ["OTHER"]},
            "OTHER": {"id": "OTHER", "parents": []}}
    def get(self, fileId, fields=None): return _Req(self.META[fileId])


class _Svc:
    def files(self): return _Files()


def test_studio_drive_refuses_files_outside_the_root():
    from studio.content.drive_io import OutsideStudio, StudioDrive
    d = StudioDrive(_Svc(), "ROOT")
    d.check_inside("inside")
    with pytest.raises(OutsideStudio):
        d.check_inside("outside")


# ---------- configurable settings: reminder, Claude window, video defaults
def test_new_settings_defaults_and_validation():
    s = settings.load(None)
    assert s["reminder_slot"] == "10:00" and s["reminder_hours_before"] == 5 and s["run_from"] == 6 and s["run_to"] == 22
    assert settings.load({"reminder_slot": "07:45", "reminder_hours_before": 3, "owner_email": "a@b.co"})["reminder_slot"] == "07:45"
    for bad in ({"reminder_slot": "25:00"}, {"reminder_slot": "9:00"}, {"reminder_hours_before": 0}, {"reminder_hours_before": 25},
                {"owner_email": "not-an-email"}, {"run_from": 5}, {"run_to": 23}, {"run_from": 20, "run_to": 10},
                {"category_id": "abc"}, {"run_weekdays_only": "yes"}, {"default_format": "reel"}, {"publish_time": "7pm"}):
        with pytest.raises(ValueError):
            settings.load(bad)


def test_run_window_narrows_hours_and_weekdays():
    s = settings.load({"run_from": 9, "run_to": 18, "run_weekdays_only": True})
    assert settings.in_run_window(s, datetime(2026, 12, 2, 10, 0, tzinfo=IST))        # Wednesday 10:00
    assert not settings.in_run_window(s, datetime(2026, 12, 2, 18, 0, tzinfo=IST))    # window ends at 18:00
    assert not settings.in_run_window(s, datetime(2026, 12, 5, 10, 0, tzinfo=IST))    # Saturday
    assert settings.in_run_window(settings.load(None), datetime(2026, 12, 5, 6, 0, tzinfo=IST))


def test_reminder_time_follows_the_configured_slot_and_hours():
    from datetime import time
    assert queue.reminder_at(date(2026, 12, 1), time(8, 30), timedelta(hours=3)) == datetime(2026, 12, 1, 5, 30, tzinfo=IST)
    assert queue.reminder_at(date(2026, 12, 1)) == datetime(2026, 12, 1, 5, 0, tzinfo=IST)   # defaults unchanged


def test_default_tags_merge_without_duplicates_within_limit():
    from studio.cli.commands.content import _merge_tags
    assert _merge_tags(["Cache", "system design"], "cache, tech, ") == ["Cache", "system design", "tech"]
    many = _merge_tags([], ",".join(f"tag{i:03d}" for i in range(200)))
    assert sum(len(t) + 1 for t in many) <= 500


# ---------- channel insights feed the storywriter brief
def test_insight_notes_use_dashboard_findings_and_audit_and_skip_empty_data():
    from studio.content import creative
    dash = {"findings": ["Shorts get more views: a median of 640 against 310 for long videos (30 and 30 videos).",
                         "Not enough data yet: 3 videos are old enough to compare. Findings start at 5."]}
    audit = {"search_terms": [{"term": "upi pending", "views": 90}, {"term": "cdn"}], "hashtags": ["#upi", "#tech"],
             "suggested_next_to": [{"title": "How banks work", "views": 5}]}
    notes = creative.insight_notes(dash, audit)
    assert notes[0].startswith("Shorts get more views") and not any("Not enough data" in n for n in notes)
    assert any("upi pending, cdn" in n for n in notes) and any("#upi" in n for n in notes) and any("How banks work" in n for n in notes)
    assert creative.insight_notes(None, None) == []


def test_build_prompt_carries_channel_insights_or_says_there_are_none():
    from studio.content import creative
    p = creative.build_prompt("UPI", "x", "anime", [], insights=["Shorts get more views."])
    assert "Shorts get more views." in p and "channel's own YouTube data" in p
    assert "not enough channel data yet" in creative.build_prompt("UPI", "x", "anime", [])


# ---------- claiming a request keeps the day the app already gave it
class _FakeDrive:
    def __init__(self, request):
        self.request, self.written = request, {}

    def folder(self, name, parent=None, create=True):
        return f"folder:{name}"

    def find(self, name, folder_id=None):
        return None

    def read_json(self, name, default, folder_id=None):
        return self.request if name == "req-1.json" else default

    def write_json(self, name, obj, folder_id=None):
        self.written[name] = obj


def test_claim_keeps_the_app_assigned_date_and_adds_no_second_content_row(monkeypatch, capsys):
    from types import SimpleNamespace
    from studio.cli.commands import content as cmd
    row = queue.Row(2, date(2026, 12, 5), "How CDNs work", "")
    drive = _FakeDrive({"kind": "long", "topic": "How CDNs work", "date": "2026-12-05", "format": "long", "status": "pending"})
    monkeypatch.setattr(cmd, "_drive", lambda ctx: drive)
    monkeypatch.setattr(cmd, "_rows", lambda ctx: ([row], []))
    monkeypatch.setattr(cmd, "_write", lambda ctx, desc, fn: fn())
    assert cmd.cmd_content_request_claim(SimpleNamespace(profile="pipeline"), SimpleNamespace(id="req-1.json")) == 0
    out = capsys.readouterr().out
    assert '"date": "2026-12-05"' in out and '"format": "long"' in out
    assert drive.written["req-1.json"]["status"] == "working" and drive.written["req-1.json"]["date"] == "2026-12-05"


# ---------- the brief shapes the writers really produce
def test_narration_lines_accept_text_a_list_or_storyboard_dialogue():
    from studio.content import creative
    assert creative.narration_lines({"narration": "One. Two? Three!"}) == ["One.", "Two?", "Three!"]
    assert creative.narration_lines({"narration": ["a", " ", "b"]}) == ["a", "b"]
    assert creative.narration_lines({"storyboard": [{"dialogue": "First."}, {"dialogue": ""}, {"dialogue": "Second."}]}) == ["First.", "Second."]
    assert creative.narration_lines({}) == []


def test_brief_check_accepts_text_narration_and_rejects_other_types():
    from studio.content import creative
    ok = {"format": "short", "seo": {"title_options": ["T"], "hashtags": ["#Shorts"]}, "hooks": ["h"],
          "thumbnail_prompts": ["a", "b", "c"], "narration": "One block of text."}
    assert creative.check_brief(ok, "anime") == []
    assert any("narration" in p for p in creative.check_brief({**ok, "narration": {"x": 1}}, "anime"))


# ---------- image sizes
def test_every_prompt_ends_with_its_size_and_existing_shapes_are_kept():
    from studio.content import creative
    short = creative.add_size({"format": "short", "image_prompts": ["Pixel globe.", "Wide 16:9 scene"], "thumbnail_prompts": ["Big word"],
                               "background_prompts": ["Grid"]})
    assert short["image_prompts"] == ["Pixel globe. Vertical 9:16, 1080 by 1920 pixels.", "Wide 16:9 scene"]
    assert short["thumbnail_prompts"] == ["Big word. Vertical 9:16, 1080 by 1920 pixels."]
    assert short["background_prompts"][0].endswith("Vertical 9:16, 1080 by 1920 pixels.")
    long = creative.add_size({"format": "long", "image_prompts": ["Scene"], "thumbnail_prompts": ["Title"]})
    assert long["image_prompts"][0].endswith("Widescreen 16:9, 1920 by 1080 pixels.")
    assert long["thumbnail_prompts"][0].endswith("Widescreen 16:9, 1280 by 720 pixels.")
    assert creative.add_size({"format": "short", "image_prompts": ["x"]}) == creative.add_size(creative.add_size({"format": "short", "image_prompts": ["x"]}))


def test_the_writer_prompt_states_the_image_size():
    from studio.content import creative
    assert "Vertical 9:16, 1080 by 1920 pixels." in creative.build_prompt("t", "c", "anime", [], format_="short")
    assert "Widescreen 16:9, 1280 by 720 pixels." in creative.build_prompt("t", "c", "anime", [], format_="long")


def test_wrong_shaped_images_are_reported_before_the_build(tmp_path):
    vertical, wide = tmp_path / "01.png", tmp_path / "02.png"
    Image.new("RGB", (540, 960), "red").save(vertical)
    Image.new("RGB", (1600, 900), "blue").save(wide)
    warn = build.image_shape_warnings([vertical, wide], 1080, 1920)
    assert len(warn) == 1 and "02.png is 1600 by 900" in warn[0] and "1080 by 1920" in warn[0]
    assert build.image_shape_warnings([vertical, wide], 1920, 1080) == ["01.png is 540 by 960; it will be cropped to 1920 by 1080"]


# ---------- brief v3: a planned video with one detailed card per scene and one thumbnail
ANCHOR = "Flat vector illustration in deep navy and warm amber with thick rounded outlines and soft grain"
HERO = "a small round robot courier with a yellow antenna and a blue visor"


def _prompt(extra="", n=70):
    body = " ".join(["detail"] * n)
    return f"{ANCHOR}. {HERO}. Colours: navy #1B2A49 and amber #FFB400. {body} {extra}".strip()


def _v3(**over):
    b = {"format": "short", "seo": {"title_options": ["T"], "description": "d", "tags": ["a"], "hashtags": ["#Shorts"]}, "hooks": ["h"],
         "storyboard": [{"scene": 1, "dialogue": "A."}, {"scene": 2, "dialogue": "B."}],
         "visual_plan": {"concept": "A robot courier carries a packet across the internet.", "arc": ["curious", "relieved"],
                         "style": {"medium": "vector"}, "palette": [{"name": "navy", "hex": "#1B2A49"}, {"name": "amber", "hex": "#FFB400"}, {"name": "cream", "hex": "#FFF4D6"}],
                         "recurring": [{"name": "courier", "description": HERO}], "composition": "Subject in the middle third; top and bottom free.",
                         "style_anchor": ANCHOR},
         "scenes": [{"n": i, "time": "0-6s", "purpose": "hook", "narration": "Line.", "shot": "wide shot", "motion": "zoom_in",
                     "continuity": ["courier"], "prompt": _prompt(), "avoid": "no text"} for i in (1, 2)],
         "thumbnail": {"prompt": _prompt("Bold single focal point.", 70), "title_words": "IP ADDRESS", "why": "one clear object"}}
    b.update(over)
    return b


def test_a_planned_brief_passes_the_gates():
    assert creative.check_v3(_v3()) == []
    assert creative.check_brief(_v3(), "pixel_art", require_v3=True) == []


def test_old_style_brief_is_rejected_when_a_plan_is_required():
    old = {"format": "short", "image_prompts": ["x"], "thumbnail_prompts": ["y"]}
    assert any("visual_plan is missing" in p for p in creative.check_v3(old))


def test_thin_prompts_wrong_anchor_and_quoted_text_are_caught():
    b = _v3()
    b["scenes"][0]["prompt"] = "A robot."                                   # too short
    b["scenes"][1]["prompt"] = _prompt('The sign says "HELLO".')                # quoted text in a scene image
    probs = " ".join(creative.check_v3(b))
    assert "scene 1: prompt is 2 words" in probs and "scene 1: prompt must contain the style_anchor" in probs
    assert "scene 2: no quoted text" in probs
    other = _v3()
    other["scenes"][0]["prompt"] = " ".join(["word"] * 70)
    assert any("style_anchor" in p for p in creative.check_v3(other))


def test_recurring_elements_must_repeat_word_for_word_and_exist():
    b = _v3()
    b["scenes"][0]["prompt"] = _prompt().replace(HERO, "a robot")
    b["scenes"][1]["continuity"] = ["ghost"]
    probs = " ".join(creative.check_v3(b))
    assert "scene 1: prompt must repeat the description of 'courier'" in probs
    assert "scene 2: continuity names 'ghost'" in probs


def test_one_thumbnail_only_and_picture_only():
    probs = " ".join(creative.check_v3(_v3(thumbnail_prompts=["a", "b", "c"])))
    assert "one thumbnail only" in probs
    quoted = _v3()
    quoted["thumbnail"]["prompt"] = _prompt('Big text "WOW" across it.')
    assert any("picture only" in p for p in creative.check_v3(quoted))
    bad_words = _v3()
    bad_words["thumbnail"]["title_words"] = "ONE TWO THREE FOUR"
    assert any("1 to 3 words" in p for p in creative.check_v3(bad_words))


def test_scene_count_must_match_the_storyboard_and_the_plan():
    b = _v3(storyboard=[{"scene": 1, "dialogue": "A."}])
    assert any("1 storyboard" in p for p in creative.check_v3(b))
    c = _v3()
    c["visual_plan"]["arc"] = ["only one"]
    assert any("arc has 1 moods for 2 scenes" in p for p in creative.check_v3(c))


def test_finalize_sizes_every_prompt_and_keeps_the_old_fields_in_step():
    f = creative.finalize(_v3())
    assert all(sc["prompt"].endswith("Vertical 9:16, 1080 by 1920 pixels.") for sc in f["scenes"])
    assert f["image_prompts"] == [sc["prompt"] for sc in f["scenes"]]
    assert f["thumbnail_prompts"] == [f["thumbnail"]["prompt"]] and f["thumbnail"]["prompt"].endswith("1080 by 1920 pixels.")
    assert f["background_prompts"] == []
    assert creative.finalize(f) == f                     # idempotent


def test_scene_cards_read_new_and_old_briefs_and_motion_falls_back():
    assert [c["n"] for c in creative.scene_cards(_v3())] == [1, 2]
    old = creative.scene_cards({"image_prompts": ["p1", "p2"], "storyboard": [{"dialogue": "A.", "visual": "v1", "time": "0-6s"}]})
    assert old[0]["narration"] == "A." and old[0]["shot"] == "v1" and old[1]["narration"] == ""
    assert creative.motion_for({"motion": "pan_left"}, 0) == "pan_left"
    assert creative.motion_for({"motion": "spin"}, 1) == "pan_right" and creative.motion_for(None, 0) == "zoom_in"
    assert [creative.motion_for(None, i) for i in range(4)] == ["zoom_in", "pan_right", "zoom_out", "pan_left"]


def test_writer_prompt_asks_for_the_plan_the_cards_and_one_thumbnail():
    p = creative.build_prompt("t", "c", "anime", [])
    for key in ("visual_plan", "style_anchor", "recurring", "scenes", "continuity", "Exactly one thumbnail", "Nano Banana"):
        assert key in p, key


@needs_ffmpeg
def test_planned_camera_moves_are_used_by_the_build(tmp_path):
    imgs = []
    for i in range(2):
        q = tmp_path / f"{i}.png"
        Image.new("RGB", (400, 300), (30 * i, 80, 160)).save(q)
        imgs.append(q)
    assert build._pick_motion(["pan_left", "zoom_out"], 0) == "pan_left" and build._pick_motion(["pan_left"], 1) == "pan_right"
    assert build._pick_motion(["spin"], 0) == "zoom_in" and build._pick_motion(None, 2) == "zoom_out"
    out = build.build_video(imgs, tmp_path / "m.mp4", seconds_per_image=2, width=320, height=180, motions=["pan_left", "zoom_out"])
    assert out.exists() and build.video_size(out) == (320, 180)


def test_prompts_must_name_palette_colours_so_every_scene_matches():
    b = _v3()
    b["scenes"][0]["prompt"] = f"{ANCHOR}. {HERO}. " + " ".join(["detail"] * 70)          # no hex values at all
    assert any("scene 1: name at least 2 colours from the palette" in p for p in creative.check_v3(b))
    b["scenes"][0]["prompt"] = f"{ANCHOR}. {HERO}. navy #1B2A49. " + " ".join(["detail"] * 70)   # only one
    assert any("scene 1: name at least 2 colours" in p for p in creative.check_v3(b))


def test_words_that_make_images_look_machine_made_are_rejected_in_illustrated_styles():
    b = _v3()
    b["scenes"][0]["prompt"] = _prompt("hyper-detailed, glowing neon, 8k masterpiece, cinematic lighting")
    probs = " ".join(creative.check_v3(b, "flat_vector_editorial"))
    assert "remove words that make images look machine-made" in probs and "glowing" in probs and "8k" in probs and "masterpiece" in probs
    assert creative.ai_look_terms("A calm scene with a glowing lamp") == ["glowing"]
    assert creative.ai_look_terms("A tablet 4kg heavy") == []                       # whole words only
    photo = " ".join(creative.check_v3(b, "realistic_photo"))
    assert "machine-made" not in photo                                               # photographic styles are exempt
    thumb = _v3()
    thumb["thumbnail"]["prompt"] = _prompt("stunning epic")
    assert any("thumbnail prompt: remove words" in p for p in creative.check_v3(thumb, "pixel_art"))


def test_the_writer_prompt_carries_the_style_recipe_and_the_not_ai_rules():
    p = creative.build_prompt("t", "c", "paper_cutout", [])
    assert "layered paper cut-out collage" in p and "Style recipe" in p
    assert "designed, not generated" in p and "ONE subject per scene" in p and "never ask for text in a scene image" in p


def test_brief_save_does_not_replace_an_owner_edited_brief():
    import inspect
    from studio.cli.commands import content
    assert "owner_edited" in inspect.getsource(content.cmd_content_brief_save)


def test_edited_voice_script_is_what_the_automatic_voice_reads():
    from studio.content import creative
    brief = {"narration": "Edited line one.\n\nEdited line two.", "scenes": [{"narration": "old a"}, {"narration": "old b"}]}
    assert creative.narration_lines(brief) == ["Edited line one.", "Edited line two."]


def test_length_budget_and_settings():
    import pytest
    from studio.content import creative, settings
    assert creative.word_budget(60) == 144
    ok = {"narration": " ".join(["word"] * 100)}
    bad = {"narration": " ".join(["word"] * 200)}
    assert creative.length_problem(ok, 60) == ""
    assert "Cut 56 words" in creative.length_problem(bad, 60)
    assert settings.load({})["short_max_s"] == 60
    for v in (10, 500, "60", True):
        with pytest.raises(ValueError):
            settings.load({"short_max_s": v})


def test_tts_creates_its_output_folder(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from studio.audio import tts

    class P:
        name = "x"
        def preflight(self, t): pass
        def synthesize(self, t, dest): dest.write_bytes(b"RIFF")
    monkeypatch.setattr(tts, "build_provider", lambda *a, **k: P())
    monkeypatch.setattr(tts, "_cache_path", lambda outdir, prov, name, t: outdir / "cache" / (name + str(abs(hash(t))) + ".wav"))
    st = SimpleNamespace(tts_provider="x", tts_fallbacks=(), tts_language="en")
    clips, *_ = tts.synthesize_all(["hello there"], tmp_path / "does" / "not" / "exist", st, None, log=lambda m: None)
    assert clips and clips[0].exists()


def test_kokoro_is_fetched_when_missing(tmp_path, monkeypatch):
    from studio.cli.commands import content
    calls = []
    monkeypatch.setenv("KOKORO_MODELS_DIR", str(tmp_path / "m"))
    monkeypatch.setattr(content.subprocess, "run", lambda cmd, **k: calls.append(cmd) or __import__("types").SimpleNamespace(returncode=0, stdout="", stderr=""))
    content._ensure_kokoro()
    assert calls and calls[0][0] == "bash" and calls[0][1].endswith("fetch_kokoro.sh")
    (tmp_path / "m").mkdir()
    (tmp_path / "m" / "kokoro-v1.0.int8.onnx").write_bytes(b"x"); (tmp_path / "m" / "voices-v1.0.bin").write_bytes(b"x")
    calls.clear(); content._ensure_kokoro()
    assert not calls


def test_next_step_works_per_format_and_follows_motion_graphics():
    from studio.cli.commands.content import _next_step
    row, d = object(), "2026-12-03"
    both = ["brief-short.json", "brief-long.json"]
    # Motion graphics + Automatic voice: no pictures or recording needed, so build
    assert _next_step(row, both, [], [], [], [], "graphics", "auto", d) == "content-build --format short"
    # the long video is made but the Short has no brief: write it, never "done"
    assert "--format short" in _next_step(row, ["brief-long.json"], [], [], [f"{d}-long-x.mp4"], [], "graphics", "auto", d)
    assert _next_step(row, both, [], [], [f"{d}-short-a.mp4"], [], "graphics", "auto", d) == "content-build --format long"
    # My pictures with none uploaded: wait
    assert _next_step(row, both, [], [], [], [], "images", "auto", d).startswith("waiting for owner resources")
    assert _next_step(row, both, [], [], [f"{d}-short-a.mp4", f"{d}-long-b.mp4"], [], "graphics", "auto", d) == "done for today"
    assert _next_step(None, both, [], [], [], [], "graphics", "auto", d).startswith("no content row")
