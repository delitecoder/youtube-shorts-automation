"""`studio content-*` commands: the owner content flow (rules.md section 11).

Drive I/O is confined to the "YouTubeAutomation Studio" folder (config/content.yaml). Writes respect DRY_RUN:
with DRY_RUN=true nothing is written to Drive and the command reports what it would do.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
from datetime import date, datetime
from pathlib import Path

from studio.cli.common import out
from studio.core.config import RUNTIME_DIR
from studio.orchestration.context import Ctx


def _cfg() -> dict:
    from studio.content.drive_io import load_config
    return load_config()


def _drive(ctx: Ctx):
    from studio.content.drive_io import StudioDrive
    from studio.core.google_auth import build_service
    return StudioDrive(build_service("drive", "v3", ctx.profile), _cfg()["root_folder_id"])


def _rows(ctx: Ctx):
    from studio.content import queue
    from studio.core.google_auth import build_service
    cfg = _cfg()
    svc = build_service("sheets", "v4", ctx.profile)
    values = svc.spreadsheets().values().get(spreadsheetId=cfg["content_sheet_id"],
                                             range=f"{cfg['content_tab']}!A1:C1000").execute().get("values", [])
    return queue.parse_rows(values)


def _today() -> date:
    from studio.content.queue import IST
    return datetime.now(IST).date()


def _day(a) -> str:
    return a.date or _today().isoformat()


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:50] or "video"


def _write(ctx: Ctx, description: str, fn):
    """Drive write honouring DRY_RUN (recorded instead of performed)."""
    return ctx.external_write(description, fn)


# ---------------------------------------------------------------- status
def cmd_content_status(ctx: Ctx, a) -> int:
    from studio.content import settings as st
    d = _day(a)
    rows, problems = _rows(ctx)
    dr = _drive(ctx)
    row = next((r for r in rows if r.date.isoformat() == d), None)
    res = dr.folder("resource", create=False)
    day_folder = dr.folder(d, res, create=False) if res else None
    files = dr.list_files(day_folder) if day_folder else []
    images = [f["name"] for f in files if f["mimeType"].startswith("image/")]
    audio = [f["name"] for f in files if f["mimeType"].startswith("audio/") or f["name"].endswith(".webm")]
    briefs = [f["name"] for f in files if f["name"].startswith("brief-") and not f["name"].startswith("brief-draft")]
    vids = dr.folder("videos", create=False)
    made = [f["name"] for f in dr.list_files(vids, name_prefix=d)] if vids else []
    req = dr.folder("requests", create=False)
    pending = [f["name"] for f in (dr.list_files(req) if req else [])
               if dr.read_json_id(f["id"], {}).get("status") == "pending"]
    cfg_settings = st.load(dr.read_json("settings.json", {}))
    from studio.content import creative as _cr
    day_json = dr.read_json("day.json", {}, day_folder) if day_folder else {}
    voice_choice = day_json.get("voice") if day_json.get("voice") in ("record", "auto") else cfg_settings["voice"]
    from studio.content.queue import IST
    in_window = st.in_run_window(cfg_settings, datetime.now(IST))
    mode = _visual_mode(dr, day_folder, cfg_settings)
    nxt = _next_step(row, briefs, images, audio, made, pending, mode, voice_choice, d)
    if not in_window:
        nxt = (f"outside the owner's Claude window ({cfg_settings['run_from']}:00 to {cfg_settings['run_to']}:00 IST"
               f"{', weekdays only' if cfg_settings['run_weekdays_only'] else ''}): stop now")
    out({"ok": True, "date": d, "row": row and {"title": row.title, "content": row.content},
         "sheet_problems": problems, "resources": {"images": images, "audio": audio, "briefs": briefs},
         "videos": made, "pending_requests": pending, "in_window": in_window, "voice": voice_choice, "visuals": mode,
         "todo": _todo(briefs, images, audio, made, mode, voice_choice, d),
         "settings": cfg_settings, "next": nxt})
    return 0


def _visual_mode(dr, day_folder, settings) -> str:
    """This day's visuals choice (day.json), else the owner's default in Settings."""
    v = (dr.read_json("day.json", {}, day_folder) or {}).get("visuals") if day_folder else None
    return v if v in ("graphics", "images") else settings["visual_mode"]


def _todo(briefs, images, audio, made, mode, voice, date="") -> list:
    """Per format: has a brief, has what the build needs, already made."""
    rows = []
    for fmt in ("short", "long"):
        needs = []
        if mode == "images" and not images:
            needs.append("images")
        if voice == "record" and not audio:
            needs.append("voice recording")
        rows.append({"format": fmt, "brief": f"brief-{fmt}.json" in briefs, "needs": needs,
                     "made": any(m.startswith(f"{date}-{fmt}-") if date else f"-{fmt}-" in m for m in made)})
    return rows


def _next_step(row, briefs, images, audio, made, pending, mode="graphics", voice="auto", date="") -> str:
    if pending:
        return "on-demand request pending: run content-requests"
    if row is None:
        return "no content row today: stop (rules.md 11.1)"
    todo = [t for t in _todo(briefs, images, audio, made, mode, voice, date) if not t["made"]]
    if not todo:
        return "done for today"
    for t in todo:
        if not t["brief"]:
            return f"research + storywriter, then content-brief-save --format {t['format']}"
    for t in todo:
        if not t["needs"]:
            return f"content-build --format {t['format']}"
    return "waiting for owner resources in resource/<date>/: " + ", ".join(f"{t['format']} needs {' and '.join(t['needs'])}" for t in todo)


# ---------------------------------------------------------------- style
def cmd_content_style(ctx: Ctx, a) -> int:
    from studio.content import style
    d = date.fromisoformat(_day(a))
    dr = _drive(ctx)
    hist = dr.read_json("styles.json", [])
    same_day = next((h["style"] for h in hist if h["date"] == d.isoformat()), None)
    if same_day:
        out({"ok": True, "date": d.isoformat(), "style": same_day, "reused_for_same_day": True})
        return 0
    try:
        s = style.pick_style(d, [(date.fromisoformat(h["date"]), h["style"]) for h in hist])
    except style.NoFreshStyle as e:
        out({"ok": False, "error": str(e)})
        return 2
    hist.append({"date": d.isoformat(), "style": s})
    _write(ctx, f"styles.json += {d} {s}", lambda: dr.write_json("styles.json", hist))
    out({"ok": True, "date": d.isoformat(), "style": s, "previous": hist[-2]["style"] if len(hist) > 1 else None})
    return 0


# ---------------------------------------------------------------- brief
def cmd_content_brief_save(ctx: Ctx, a) -> int:
    from studio.content import creative
    brief = json.loads(Path(a.file).read_text(encoding="utf-8"))
    brief.setdefault("format", a.format)
    problems = creative.check_brief(brief, a.style, a.previous_style, require_v3=True)
    if problems:
        out({"ok": False, "problems": problems})
        return 2
    if brief.get("format", a.format) == "short":
        from studio.content import settings as _st
        limit = _st.load(_drive(ctx).read_json("settings.json", {}))["short_max_s"]
        too_long = creative.length_problem(brief, limit)
        if too_long:
            out({"ok": False, "problems": [too_long]})
            return 2
    dr = _drive(ctx)
    res = dr.folder("resource")
    day = dr.folder(_day(a), res)
    from studio.content import settings as _st2
    if _visual_mode(dr, day, _st2.load(dr.read_json("settings.json", {}))) == "graphics":
        from studio.content import graphics
        brief["visual_mode"] = "graphics"              # Motion graphics chosen: no pictures, every scene needs a graphic
        bad = graphics.problems(brief)
        if bad:
            out({"ok": False, "problems": bad, "error": "Motion graphics is on: give every scene a graphic, then save again"})
            return 2
    brief["style"] = a.style
    brief = creative.finalize(brief)                 # every prompt ends with its size; image_prompts follow the scene cards
    name = f"brief-{brief['format']}.json"
    if (dr.read_json(name, {}, day) or {}).get("owner_edited"):
        out({"ok": False, "error": f"{name} was edited by the owner; not replaced"})
        return 2
    _write(ctx, f"resource/{_day(a)}/{name}", lambda: dr.write_json(name, brief, day))
    n_img = len(brief.get("image_prompts") or []) or 1
    need = f"{n_img} image{'s' if n_img != 1 else ''} (01, 02, ...)"
    from studio.content import settings as st
    if st.load(dr.read_json("settings.json", {}))["voice"] != "auto":
        need += " and your voice recording"
    from studio.content import feedback as fb
    _write(ctx, "learnings applied", lambda: dr.write_json("learnings.json", fb.mark_applied(dr.read_json("learnings.json", []))))
    text = (f"Script ready for {_day(a)} ({brief['format']}): motion graphics, nothing to upload. Claude builds the video at its next run."
            if brief.get("visual_mode") == "graphics" else f"Script ready for {_day(a)} ({brief['format']}): please upload {need} in Plan.")
    _write(ctx, "notify owner: resources needed", lambda: _notify(dr, text))
    out({"ok": True, "saved": f"resource/{_day(a)}/{name}", "asked_owner_for": "nothing (motion graphics)" if brief.get("visual_mode") == "graphics" else need})
    return 0


# ---------------------------------------------------------------- topic suggestions
def cmd_content_suggestions_save(ctx: Ctx, a) -> int:
    items = json.loads(Path(a.file).read_text(encoding="utf-8"))
    problems = []
    if not isinstance(items, list) or not 2 <= len(items) <= 3:
        problems.append("need 2 or 3 suggestions")
    for i, x in enumerate(items if isinstance(items, list) else []):
        if not (x.get("topic") or "").strip() or not (x.get("description") or "").strip():
            problems.append(f"suggestion {i + 1}: topic and description are required")
        if x.get("kind", "short") not in ("short", "long"):
            problems.append(f"suggestion {i + 1}: kind must be short or long")
    if problems:
        out({"ok": False, "problems": problems})
        return 2
    dr = _drive(ctx)
    _write(ctx, "topic_suggestions.json", lambda: dr.write_json("topic_suggestions.json", items))
    out({"ok": True, "saved": len(items)})
    return 0


# ---------------------------------------------------------------- on-demand: give the request a date
def cmd_content_request_claim(ctx: Ctx, a) -> int:
    """Pick the first date from today with no brief for this format, add a Content row if the date has none."""
    from datetime import timedelta
    from studio.core.google_auth import build_service
    dr = _drive(ctx)
    req_folder = dr.folder("requests")
    r = dr.read_json(a.id, None, req_folder)
    if r is None:
        out({"ok": False, "error": f"no request {a.id}"})
        return 2
    fmt = "long" if r.get("kind") == "long" or r.get("format") == "long" else "short"
    res = dr.folder("resource")
    rows, _ = _rows(ctx)
    taken = {x.date.isoformat() for x in rows}
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(r.get("date", ""))):
        day = r["date"]                      # the app already gave this request its day, Content row and folder
    else:
        d = _today()
        for _ in range(60):
            folder = dr.folder(d.isoformat(), res, create=False)
            if not folder or not dr.find(f"brief-{fmt}.json", folder):
                break
            d += timedelta(days=1)
        day = d.isoformat()
    if day not in taken:
        cfg = _cfg()
        svc = build_service("sheets", "v4", ctx.profile)
        _write(ctx, f"Content row {day}", lambda: svc.spreadsheets().values().append(
            spreadsheetId=cfg["content_sheet_id"], range=f"{cfg['content_tab']}!A:C", valueInputOption="RAW",
            insertDataOption="INSERT_ROWS", body={"values": [[day, r.get("topic", ""), r.get("notes", "")]]}).execute())
    r.update({"status": "working", "date": day, "format": fmt})
    _write(ctx, f"requests/{a.id} -> {day}", lambda: dr.write_json(a.id, r, req_folder))
    out({"ok": True, "date": day, "format": fmt, "topic": r.get("topic")})
    return 0


# ---------------------------------------------------------------- build
def cmd_content_build(ctx: Ctx, a) -> int:
    from studio.content import build, creative, polish, settings as st
    from studio.content.drive_io import load_config
    d = _day(a)
    cfg = load_config()
    w, h = cfg["formats"][a.format]["width"], cfg["formats"][a.format]["height"]
    dr = _drive(ctx)
    res = dr.folder("resource", create=False)
    day = dr.folder(d, res, create=False) if res else None
    if not day:
        out({"ok": False, "error": f"no resource/{d}/ folder yet"})
        return 2
    work = RUNTIME_DIR / "work" / "content" / d / a.format
    work.mkdir(parents=True, exist_ok=True)
    brief = dr.read_json(f"brief-{a.format}.json", {}, day)
    for f in dr.list_files(day):
        if not f["name"].startswith("brief"):
            dr.download(f["id"], work / "src" / f["name"])
    images, audio = build.list_resources(work / "src")
    settings = st.load(dr.read_json("settings.json", {}))
    mode = getattr(a, "visuals", None) or _visual_mode(dr, day, settings)
    if mode == "images" and not images:
        out({"ok": False, "error": "no images in the resource folder: upload pictures, or switch this video to Motion graphics"})
        return 2
    if mode == "graphics":
        from studio.content import graphics
        ok, why = graphics.available()
        if not ok:
            out({"ok": False, "error": why})
            return 2
        bad = graphics.problems(brief)
        if bad:
            out({"ok": False, "problems": bad, "error": "the brief has no usable graphics; the storywriter must add a graphic to every scene"})
            return 2
    day_voice = (dr.read_json("day.json", {}, day) or {}).get("voice")      # this video's own choice beats the global setting
    units = polish.voice_units(brief)
    use_auto = day_voice == "auto" or (not audio and day_voice != "record" and settings["voice"] == "auto")
    voice, used_auto, timings, provider = None, False, [], ""
    if use_auto:                                                          # a switch to Automatic wins even if a recording exists
        if not units:
            out({"ok": False, "error": "the brief has no voice script to speak"})
            return 2
        try:
            voice, timings, provider = polish.synth_voice(ctx, units, work)
        except polish.NaturalVoiceUnavailable as e:                       # the robotic offline voice is not used unless the owner asks
            out({"ok": False, "error": str(e)})
            return 2
        used_auto = True
    elif audio:
        voice = build.clean_voice(audio[0], work / "voice_clean.wav")      # a recording the owner made always beats the global setting
        timings = polish.timings_from_words(units, build.duration_seconds(voice)) if units else []
    if voice is None:
        out({"ok": False, "error": "no voice: record narration in the app, or switch this video's voice to Automatic"})
        return 2
    if a.format == "short":
        spoken, limit = build.duration_seconds(voice), settings["short_max_s"]
        if spoken > limit + 2:
            out({"ok": False, "error": f"the voice is {spoken:.0f} s but the limit for a Short is {limit} s. Shorten the voice script in the app "
                                       f"(about {creative.word_budget(limit)} words) or raise the limit in Settings, then build again. Nothing was rendered."})
            return 2
    title = (brief.get("seo", {}).get("title_options") or [a.title or d])[0]
    shape_warnings = [] if mode == "graphics" else build.image_shape_warnings(images, w, h)
    thumb_words = polish.title_words_for(brief, title)
    vdur = build.duration_seconds(voice)
    if mode == "graphics":
        cuts = [t["start"] for t in timings[1:]] if timings else []
        fx, fx_sources = polish.sfx_mix(voice, cuts, work / "voice_fx.wav", RUNTIME_DIR / "library" / "sfx")
        mixed = polish.normalize(fx, work / "voice_final.wav")
        outp = work / f"{d}-{a.format}-{_slug(title)}.mp4"
        r = graphics.render(brief, units, timings, mixed, work, w, h, title, thumb_words, a.format, outp)
        mp4, engines, thumb = r["video"], r["engines"], r["thumbnail"]
        chapters = r.get("chapters") or []
        motions = None
    else:
        engines = ["ffmpeg"]
        chapters = []
        motions = [creative.motion_for(sc, i) for i, sc in enumerate(creative.scene_cards(brief))] or None
        in_sync = bool(timings) and len(timings) == len(images)               # one line per picture: each picture changes when its line starts
        scene_seconds = [t["end"] - t["start"] for t in timings] if in_sync else None
        cuts = list(__import__("itertools").accumulate(scene_seconds))[:-1] if scene_seconds else [vdur * k / len(images) for k in range(1, len(images))]
        ass = work / "captions.ass"
        ass.write_text(polish.make_ass(units, timings, w, h, thumb_words) if timings else "", encoding="utf-8")
        fx, fx_sources = polish.sfx_mix(voice, cuts, work / "voice_fx.wav", RUNTIME_DIR / "library" / "sfx")
        mixed = polish.normalize(fx, work / "voice_final.wav")
        mp4 = build.build_video(images, work / f"{d}-{a.format}-{_slug(title)}.mp4", narration=mixed,
                                width=w, height=h, motions=motions, scene_seconds=scene_seconds,
                                captions_ass=ass if timings else None)
    dur, size = build.duration_seconds(mp4), build.video_size(mp4)
    if size != (w, h) or dur <= 0:
        out({"ok": False, "error": f"QC failed: size {size}, duration {dur:.1f}s"})
        return 2
    if a.format == "short" and dur > 180:
        out({"ok": False, "error": f"Short is {dur:.0f}s; YouTube Shorts must be 3 minutes or less"})
        return 2
    if mode != "graphics":
        thumb_pic = next((p for p in sorted((work / "src").iterdir()) if p.name.lower().startswith("thumb") and p.suffix.lower() in build.IMAGE_EXTS), images[0])
        thumb = polish.make_thumbnail(thumb_pic, thumb_words, work / f"{d}-{a.format}-thumbnail.jpg", tuple(creative.SIZES[a.format]["thumbnail"]))

    def upload_and_queue():
        nonlocal dr
        dr = _drive(ctx)                  # a long render takes many minutes: the old Drive connection is closed by then
        f = dr.upload(mp4, dr.folder("videos"), "video/mp4")
        tf = dr.upload(thumb, dr.folder("thumbnails"), "image/jpeg")
        q = dr.read_json("queue.json", {"items": {}})
        seo = brief.get("seo", {})
        q.setdefault("items", {})[f["id"]] = {
            "video_id": f["id"], "name": f["name"], "title": title[:100],
            "description": (seo.get("description", "") + (_chapter_text(seo.get("description", ""), chapters))
                            + ("\n\n" + settings["description_footer"] if settings["description_footer"].strip() else "")),
            "tags": _merge_tags(list(seo.get("tags", [])) + [t.lstrip("#") for t in seo.get("hashtags", [])], settings["default_tags"]),
            "category_id": settings["category_id"],
            "thumbnail_id": tf["id"], "publish_at": "", "state": "draft",
            "history": [f"{datetime.now().isoformat(timespec='seconds')} rendered"],
        }
        dr.write_json("queue.json", q)
        _notify(dr, f"New {a.format} video ready to review: {title}")
        return f["id"]

    vid = _write(ctx, f"upload {mp4.name} to videos/ and queue it", upload_and_queue)
    out({"ok": True, "video": mp4.name, "duration_s": round(dur, 1), "size": size, "drive_id": vid,
         "voice": f"automatic ({provider})" if used_auto else "recorded (cleaned)", "effects": fx_sources, "captions": bool(timings), "visuals": mode, "engines": engines, "chapters": [(round(t, 1), n) for t, n in chapters],
         "thumbnail": thumb.name, "image_warnings": shape_warnings,
         "motions": motions or [],
         "dry_run": ctx.s.dry_run})
    return 0


def _chapter_text(description: str, chapters: list) -> str:
    """YouTube chapters for a long video, added to the description once: the first at 0:00, at least three, each at least 10 s long."""
    from studio.editorial.storyboard import chapter_block
    if len(chapters) < 3 or re.search(r"(?m)^0:00 ", description or ""):
        return ""
    if any(b[0] - a[0] < 10 for a, b in zip(chapters, chapters[1:])):
        return ""
    return "\n\nChapters:\n" + chapter_block(chapters)


def _merge_tags(tags: list[str], default_tags: str) -> list[str]:
    """Video tags then the owner's default tags, no duplicates (case-insensitive), within YouTube's 500 characters."""
    seen, out_tags, used = set(), [], 0
    for t in tags + [x.strip() for x in default_tags.split(",") if x.strip()]:
        key = t.lower()
        if key in seen or not t.strip():
            continue
        if used + len(t) + 1 > 500:
            break
        seen.add(key); out_tags.append(t); used += len(t) + 1
    return out_tags


def _ensure_kokoro() -> None:
    """The free voice needs ~120 MB of model files that are not in the repo. Fetch them (checksummed) when a fresh container lacks them."""
    from studio.audio.tts import MODELS_DIR
    models = Path(os.environ.get("KOKORO_MODELS_DIR") or MODELS_DIR)
    if (models / "kokoro-v1.0.int8.onnx").exists() and (models / "voices-v1.0.bin").exists():
        return
    script = Path(__file__).resolve().parents[4] / "scripts" / "fetch_kokoro.sh"
    r = subprocess.run(["bash", str(script), str(models)], capture_output=True, text=True, timeout=900)
    if r.returncode != 0:
        raise RuntimeError("the free voice model could not be downloaded: " + (r.stderr or r.stdout).strip()[-300:])


def _auto_voice(ctx: Ctx, brief: dict, work: Path) -> Path | None:
    import dataclasses
    from studio.audio import tts
    from studio.content import creative
    lines = creative.narration_lines(brief)
    if not lines:
        return None
    (work / "tts").mkdir(parents=True, exist_ok=True)
    _ensure_kokoro()
    s = dataclasses.replace(ctx.s, tts_provider="kokoro", tts_fallbacks=())   # free, offline only
    clips, _, _ = tts.synthesize_all(lines, work / "tts", s, ctx.store, log=lambda m: None)
    lst = work / "tts" / "list.txt"
    lst.write_text("".join(f"file '{c.resolve().as_posix()}'\n" for c in clips), encoding="utf-8")
    dest = work / "voice_auto.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(lst), str(dest)],
                   check=True, timeout=300)
    return dest


def _notify(dr, text: str) -> None:
    items = dr.read_json("notifications.json", [])
    items.append({"text": text, "at": datetime.now().astimezone().isoformat(timespec="seconds")})
    dr.write_json("notifications.json", items[-200:])


# ---------------------------------------------------------------- on-demand requests
def cmd_content_requests(ctx: Ctx, a) -> int:
    dr = _drive(ctx)
    folder = dr.folder("requests")
    items = []
    for f in dr.list_files(folder):
        r = dr.read_json_id(f["id"], {})
        if a.all or r.get("status") == "pending":
            items.append({"file": f["name"], **r})
    out({"ok": True, "requests": items})
    return 0


def cmd_content_request_update(ctx: Ctx, a) -> int:
    dr = _drive(ctx)
    folder = dr.folder("requests")
    r = dr.read_json(a.id, None, folder)
    if r is None:
        out({"ok": False, "error": f"no request {a.id}"})
        return 2
    r["status"] = a.status
    if a.note:
        r["note"] = a.note
    r["updated_at"] = datetime.now().astimezone().isoformat(timespec="seconds")
    _write(ctx, f"requests/{a.id} -> {a.status}", lambda: dr.write_json(a.id, r, folder))
    if a.status in ("done", "failed"):
        _write(ctx, "notify", lambda: _notify(dr, f"On-demand video {a.status}: {r.get('topic', '')}"))
    out({"ok": True, "request": r})
    return 0


# ---------------------------------------------------------------- feedback -> learnings
def cmd_content_learn(ctx: Ctx, a) -> int:
    from studio.content import feedback
    dr = _drive(ctx)
    folder = dr.folder("feedback")
    items = [dr.read_json_id(f["id"], {}) for f in dr.list_files(folder)]
    learnings = feedback.learnings_from_feedback(items, dr.read_json("learnings.json", []))
    _write(ctx, f"learnings.json ({len(learnings)} items)", lambda: dr.write_json("learnings.json", learnings))
    out({"ok": True, "learnings": len(learnings), "notes_for_next_brief": feedback.brief_notes(learnings)})
    return 0


def cmd_content_notify(ctx: Ctx, a) -> int:
    dr = _drive(ctx)
    _write(ctx, f"notify: {a.text[:60]}", lambda: _notify(dr, a.text))
    out({"ok": True})
    return 0


# ---------------------------------------------------------------- run status + owner rules
def cmd_content_heartbeat(ctx: Ctx, a) -> int:
    """Each scheduled run records that it ran; the app warns when runs stop (e.g. usage used up)."""
    dr = _drive(ctx)
    status = {"last_run_at": datetime.now().astimezone().isoformat(timespec="seconds"), "outcome": a.outcome,
              "note": (a.note or "")[:160]}
    _write(ctx, f"claude_status.json {a.outcome}", lambda: dr.write_json("claude_status.json", status))
    out({"ok": True, **status})
    return 0


def cmd_content_insights(ctx: Ctx, a) -> int:
    """Whole-channel analysis with the pipeline's YouTube credentials, saved to Drive insights_audit.json.
    Covers every video on the channel (traffic sources, search terms, suggested-next-to, tags and hashtags)."""
    from studio.analytics import audit as au
    from studio.cli.common import _today_local
    rep = au.collect(ctx.yt_analytics, ctx.youtube, _today_local(ctx), set())
    analysis = au.analyse(rep)
    reach = au.channel_reach(ctx.youtube)
    payload = {"generated_at": datetime.now().astimezone().isoformat(timespec="seconds"), "source": "claude-run",
               "videos_read": len(rep.get("videos", [])), "analysis": analysis, "traffic": rep.get("traffic", {}),
               "search_terms": rep.get("search_terms", []), "suggested_next_to": rep.get("suggested_next_to", []),
               "tags": reach.get("tags", [])[:30], "hashtags": reach.get("hashtags", [])[:20]}
    dr = _drive(ctx)
    _write(ctx, "insights_audit.json", lambda: dr.write_json("insights_audit.json", payload))
    out({"ok": True, "videos_read": payload["videos_read"], "search_terms": len(payload["search_terms"]),
         "suggestions": analysis.get("suggestions", [])[:5]})
    return 0


def cmd_content_context(ctx: Ctx, a) -> int:
    """Everything the storywriter should use for the next brief: the owner's feedback and what the channel's data says."""
    from studio.content import creative, feedback
    dr = _drive(ctx)
    learnings = dr.read_json("learnings.json", [])
    pending = [l for l in learnings if not l.get("applied")] or learnings[-3:]
    notes = creative.insight_notes(dr.read_json("insights.json", None), dr.read_json("insights_audit.json", None))
    from studio.content import settings as _st
    cap = _st.load(dr.read_json("settings.json", {}))["short_max_s"]
    out({"ok": True, "owner_feedback": feedback.brief_notes(pending, limit=5), "channel_insights": notes,
         "short_max_seconds": cap, "short_word_budget": creative.word_budget(cap),
         "note": "Use both when writing the brief. Run content-insights first if channel_insights is empty."})
    return 0


def cmd_content_owner_rules(ctx: Ctx, a) -> int:
    """Print the owner's rules written in the app (Drive owner_rules.md). They add to rules.md; CLAUDE.md hard rules win."""
    dr = _drive(ctx)
    f = dr.find("owner_rules.md")
    text = ""
    if f:
        data = dr.svc.files().get_media(fileId=f["id"]).execute()
        text = data.decode("utf-8", "replace") if isinstance(data, bytes) else str(data)
    out({"ok": True, "owner_rules": text[:20000], "note": "Follow these unless they conflict with CLAUDE.md hard rules"})
    return 0


def register(sub) -> None:
    p = sub.add_parser("content-status"); p.add_argument("--date")
    p = sub.add_parser("content-style"); p.add_argument("--date")
    p = sub.add_parser("content-brief-save"); p.add_argument("--date"); p.add_argument("--file", required=True)
    p.add_argument("--format", choices=("short", "long"), default="short")
    p.add_argument("--style", required=True); p.add_argument("--previous-style")
    p = sub.add_parser("content-build"); p.add_argument("--date"); p.add_argument("--title")
    p.add_argument("--visuals", choices=("graphics", "images"))
    p.add_argument("--format", choices=("short", "long"), default="short")
    p = sub.add_parser("content-requests"); p.add_argument("--all", action="store_true")
    p = sub.add_parser("content-request-update"); p.add_argument("--id", required=True)
    p.add_argument("--status", required=True, choices=("working", "done", "failed"))
    p.add_argument("--note")
    sub.add_parser("content-learn")
    sub.add_parser("content-insights")
    sub.add_parser("content-context")
    p = sub.add_parser("content-suggestions-save"); p.add_argument("--file", required=True)
    p = sub.add_parser("content-request-claim"); p.add_argument("--id", required=True)
    p = sub.add_parser("content-heartbeat"); p.add_argument("--outcome", required=True, choices=("ok", "stopped", "failed", "limit"))
    p.add_argument("--note")
    sub.add_parser("content-owner-rules")
    p = sub.add_parser("content-notify"); p.add_argument("--text", required=True)
