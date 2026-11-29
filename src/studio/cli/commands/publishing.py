"""`studio` commands: publishing."""
from __future__ import annotations

from pathlib import Path
from studio.core.state import State
from studio.core.state import iso
from studio.core.state import utcnow
from studio.editorial import storyboard as sbmod
from studio.orchestration.context import Ctx
from studio.storage.drive import sha256_file
from studio.storage.store import is_long
from studio.storage.store import language_of
from studio.storage.store import log_error
from studio.youtube.schedule import free_slot
from studio.youtube.schedule import rfc3339
import json
import re
import subprocess
import sys

from studio.cli.common import (fit_json, CHECKPOINT_SKIP, WORK, _archive, _chapters_for, _checkpoint_name, _credits_block, load_json, out)


def cmd_submit(ctx: Ctx, a) -> int:
    rec = ctx.store.get(a.video_id)
    if rec.state != State.QUALITY_CHECK:
        out({"ok": False, "error": f"state is {rec.state.value}, need QUALITY_CHECK"})
        return 2
    meta, review = load_json(a.metadata), load_json(a.review)
    long_ = is_long(rec.video_id)
    if long_:                                   # YouTube chapters from the rendered timings
        chs = _chapters_for(rec.video_id)
        if chs and not re.search(r"(?m)^0:00 ", meta["description"]):
            meta["description"] = meta["description"].rstrip() + "\n\nChapters\n" + chs + "\n"
    credits = _credits_block(rec.video_id)
    if credits and "Credits:" not in meta["description"]:
        meta["description"] = meta["description"].rstrip() + credits
    try:
        reach = json.loads(ctx.store.get_config("channel_reach", "") or "{}")
    except ValueError:
        reach = {}
    meta = sbmod.add_reach_tags(meta, long_, language_of(rec.video_id), channel=reach)
    errs = sbmod.validate_metadata(meta, long=long_)
    if review.get("verdict") != "pass":
        errs.append("quality review verdict is not 'pass'")
    sbp = WORK / rec.video_id / "storyboard.json"
    sb = json.loads(sbp.read_text()) if sbp.exists() else {}
    novelty = {"block": [], "review": []}
    if rec.source_type == "GENERATED" and sb:
        from studio.memory import content as memory
        novelty = memory.check(ctx.store, sb, WORK / rec.video_id / "scenes", exclude_video=rec.video_id)
        errs += [f"originality: {b}" for b in novelty["block"]]
        mp4 = WORK / rec.video_id / f"{rec.video_id}.mp4"
        if mp4.exists():                       # the picture itself must be new, not only the words
            assets = [x for x in sorted((WORK / rec.video_id / "assets").glob("*"))
                      if x.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp") and not x.name.startswith("brand")]
            vis = memory.check_visuals(ctx.store, memory.frame_hashes(mp4), exclude_video=rec.video_id,
                                       language=language_of(rec.video_id), images=memory.image_hashes(assets))
            errs += [f"originality: {b}" for b in vis["block"]]
            novelty["review"] = novelty["review"] + vis["review"]
    if errs:
        out({"ok": False, "errors": errs})
        return 2
    now = utcnow()
    taken = {r.proposed_publish_at for r in ctx.store.all()
             if r.video_id != rec.video_id and r.proposed_publish_at and is_long(r.video_id) == long_
             and language_of(r.video_id) == language_of(rec.video_id) and r.state in
             (State.AWAITING_APPROVAL, State.APPROVED, State.UPLOADING, State.SCHEDULED)}
    try:
        slots = json.loads(ctx.store.get_config("publish_slots", "") or "{}").get("slots")
    except ValueError:
        slots = None
    lang = language_of(rec.video_id)
    if lang == "ta":
        slot = rfc3339(free_slot(now, taken, ctx.s.long_publish_time_ta if long_ else ctx.s.publish_time_ta,
                                 ctx.s.timezone, ctx.s.min_lead_minutes))
    elif long_:
        slot = rfc3339(free_slot(now, taken, ctx.s.long_publish_time, ctx.s.timezone, ctx.s.min_lead_minutes))
    else:
        slot = rfc3339(free_slot(now, taken, ctx.s.publish_time, ctx.s.timezone, ctx.s.min_lead_minutes,
                                 weekday_slots=slots))
    qr = json.loads(rec.quality_report or "{}") | {"review": review}
    qr["youtube"] = {"category_id": str(meta.get("category_id", ctx.s.youtube_category_id)), "made_for_kids": False,
                     "synthetic": ctx.s.synthetic_media,
                     "language": lang, "embeddable": True, "public_stats": True}
    if sb.get("category"):                            # VideoRecord has no category column (Apps Script contract)
        from studio.playlists.planner import plan as playlist_plan
        pl = playlist_plan(ctx.store, rec.video_id, sb["category"])
        if pl:
            qr["playlist"] = pl                        # executed by the Apps Script after the approved upload
    qr["checks"] = _checks_summary(rec.video_id, qr)
    cp = WORK / rec.video_id / "image_credits.json"
    if cp.exists():
        qr["images"] = [{k: e.get(k) for k in ("file", "creator", "license", "page_url", "requires_permission",
                                                "visual_unverified", "description")}
                        for e in json.loads(cp.read_text())]
    fields = dict(title=meta["title"], description=meta["description"], tags=json.dumps(meta["tags"]),
                  pinned_comment=meta["pinned_comment"], hook=meta.get("hook", rec.hook),
                  quality_report=fit_json(qr), proposed_publish_at=slot)
    if rec.source_type == "GENERATED":
        path = Path(a.video or WORK / rec.video_id / f"{rec.video_id}.mp4")
        digest = sha256_file(path)
        up = ctx.external_write(f"upload {path.name} to 02_Generated", lambda: ctx.drive.upload(
            path, "generated", "video/mp4", f"{rec.video_id} generated by studio"))
        file_id = up["id"] if up else "dry-run"
        if up and up.get("sha256Checksum") and up["sha256Checksum"] != digest:
            out({"ok": False, "error": "Drive checksum differs after upload"})
            return 2
        fields |= dict(drive_file_id=file_id, file_name=path.name, sha256=digest)
    else:
        file_id = rec.drive_file_id
    ctx.external_write(f"move {file_id} to 03_Awaiting_Approval",
                       lambda: ctx.drive.move(file_id, "awaiting_approval"))
    # Poster frame for the approval email (embedded inline; private Drive file next to the video).
    src = Path(a.video or WORK / rec.video_id / f"{rec.video_id}.mp4") if rec.source_type == "GENERATED" \
        else WORK / "src" / (rec.file_name or "")
    poster = WORK / rec.video_id / "poster.jpg"
    if src.exists():
        poster.parent.mkdir(parents=True, exist_ok=True)
        dur = float(rec.duration_s or 10)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{min(3.0, dur / 3):.2f}", "-i", str(src),
                        "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "4", str(poster)], check=False)
    # Designed thumbnail (story world + character + big words); also the approval-email poster.
    thumb = None
    if rec.source_type == "GENERATED":
        try:
            from studio.video import thumbnail as thmod
            sbp = WORK / rec.video_id / "storyboard.json"
            if sbp.exists():
                thumb = thmod.make(json.loads(sbp.read_text()), WORK / rec.video_id, long_)
        except Exception as ex:  # noqa: BLE001 - a thumbnail must never block a submit
            print(f"thumbnail skipped: {str(ex)[:200]}", file=sys.stderr)
    if thumb:
        up_t = ctx.external_write(f"upload thumbnail for {rec.video_id}",
                                  lambda: ctx.drive.upload(thumb, "awaiting_approval", "image/jpeg"))
        if up_t:
            qr["thumbnail_file_id"] = up_t["id"]
            qr["poster_file_id"] = up_t["id"]
            fields["quality_report"] = fit_json(qr)
    if poster.exists() and not qr.get("poster_file_id"):
        up_p = ctx.external_write(f"upload poster for {rec.video_id}",
                                  lambda: ctx.drive.upload(poster, "awaiting_approval", "image/jpeg"))
        if up_p:
            qr["poster_file_id"] = up_p["id"]
            fields["quality_report"] = fit_json(qr)
    fields["preview_url"] = f"https://drive.google.com/file/d/{file_id}/view"  # private: owner only
    rec = ctx.store.transition(rec.video_id, State.QUALITY_CHECK, State.AWAITING_APPROVAL, rec.version, **fields)
    memo = _remember(ctx, rec, sb, meta, qr)
    out({"ok": True, "video_id": rec.video_id, "state": rec.state.value, "proposed_publish_at": slot,
         "note": "Apps Script sends the approval email within ~5 minutes" if not ctx.s.dry_run
         else "DRY_RUN: no email will be sent", "originality_review": novelty["review"], "memory": memo})
    return 0


def _remember(ctx: Ctx, rec, sb: dict, meta: dict, qr: dict) -> dict:
    """ProductionManifest + ContentMemory rows (the learning loop's record of every creative choice).
    Never blocks a submit that already succeeded; failures are reported in the output."""
    try:
        from studio.memory import content as memory
        policy = {}
        for a in ctx.store.rows("Assignments"):
            if a.get("video_id") == rec.video_id:
                policy = json.loads(a.get("policy") or "{}") | {"exp_id": a.get("exp_id"), "arm": a.get("arm")}
        ch = policy.get("choices", {})
        tj = WORK / rec.video_id / "timings.json"
        rq = json.loads(tj.read_text()).get("qc", {}) if tj.exists() else {}
        music = next((x.get("file", "") for x in rq.get("attributions", []) if x.get("type") == "music"), "")
        ctx.store.append("ProductionManifest", {
            "recorded_at": utcnow().isoformat(), "video_id": rec.video_id,
            "format": "long" if is_long(rec.video_id) else "short", "lang": language_of(rec.video_id),
            "topic_category": sb.get("category", ""),
            "story_structure": sb.get("story_structure", ch.get("story_structure", "")),
            "hook_type": sb.get("hook_type", ch.get("hook_type", "")), "style_id": sb.get("style_id", ""),
            "visual_approaches": json.dumps(sorted({s.get("visual", {}).get("type", "") for s in sb.get("scenes", [])})),
            "pacing": ch.get("pacing", ""), "length_s": str(rec.duration_s or rq.get("duration", "")),
            "voice": rq.get("voice", ""), "audio_profile": ch.get("music_profile", ""), "music": music,
            "sfx_density": ch.get("sfx_density", ""), "thumbnail_style": sb.get("thumbnail_style", ""),
            "experiment_id": policy.get("exp_id", ""), "arm": policy.get("arm", ""), "render_s": "",
            "qc_score": "pass" if rq.get("ok") else "", "manifest_ref": f"work/{rec.video_id}/render_manifest.json"})
        n = memory.record(ctx.store, rec.video_id, sb, WORK / rec.video_id / "scenes", music, sb.get("thumbnail_style", ""))
        mp4 = WORK / rec.video_id / f"{rec.video_id}.mp4"
        thumbs = sorted((WORK / rec.video_id).glob("thumbnail*.png")) + sorted((WORK / rec.video_id).glob("thumbnail*.jpg"))
        if mp4.exists():
            assets = [x for x in sorted((WORK / rec.video_id / "assets").glob("*"))
                      if x.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp") and not x.name.startswith("brand")]
            n += memory.record_visuals(ctx.store, rec.video_id, memory.frame_hashes(mp4), memory.image_hashes(thumbs[:1]),
                                       memory.image_hashes(assets))
        return {"ok": True, "memory_rows": n}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": f"{type(e).__name__}: {str(e)[:160]}"}


def cmd_checkpoint(ctx: Ctx, a) -> int:
    """Save runtime/work/<VIDEO_ID> (JSON, assets, rendered MP4; no WAVs) to Drive 02_Generated so a
    later session can continue after a stop (token limit, crash, container reset)."""
    import zipfile
    wd = WORK / a.video_id
    if not wd.exists():
        out({"ok": False, "error": "nothing to checkpoint"})
        return 2
    zp = WORK / _checkpoint_name(a.video_id)
    with zipfile.ZipFile(zp, "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(wd.rglob("*")):
            rel = f.relative_to(wd)
            if f.is_file() and not f.name.endswith(CHECKPOINT_SKIP) and "hf" not in rel.parts \
                    and "_candidates" not in rel.parts:
                z.write(f, rel.as_posix())
    def push():
        q = (f"name = '{zp.name}' and trashed = false and '{ctx.s.folder('generated')}' in parents")
        old = ctx.drive.svc.files().list(q=q, fields="files(id)").execute().get("files", [])
        for o in old:
            ctx.drive.svc.files().delete(fileId=o["id"]).execute()
        return ctx.drive.upload(zp, "generated", "application/zip", f"checkpoint {a.video_id}")
    ctx.external_write(f"checkpoint {zp.name} to 02_Generated", push)
    out({"ok": True, "checkpoint": zp.name, "bytes": zp.stat().st_size})
    return 0


def cmd_restore(ctx: Ctx, a) -> int:
    """Restore a checkpoint saved by an earlier session into runtime/work/<VIDEO_ID>."""
    import zipfile
    wd = WORK / a.video_id
    wd.mkdir(parents=True, exist_ok=True)
    zp = WORK / _checkpoint_name(a.video_id)
    if not ctx.s.dry_run:
        q = (f"name = '{zp.name}' and trashed = false and '{ctx.s.folder('generated')}' in parents")
        hits = ctx.drive.svc.files().list(q=q, fields="files(id)").execute().get("files", [])
        if not hits:
            out({"ok": True, "restored": [], "note": "no checkpoint; continue from the current state"})
            return 0
        ctx.drive.download(hits[0]["id"], zp)
    if not zp.exists():
        out({"ok": True, "restored": [], "note": "no checkpoint"})
        return 0
    restored = []
    with zipfile.ZipFile(zp) as z:
        for n in z.namelist():
            target = (wd / n).resolve()
            if not str(target).startswith(str(wd.resolve())):      # zip-slip guard
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(z.read(n))
            restored.append(n)
    rec = ctx.store.get(a.video_id)
    have = {n.split("/")[-1] for n in restored}
    nxt = {"DISCOVERED": "research", "RESEARCHING": "storyboard" if "storyboard.json" not in have else "review/render",
           "GENERATING": "render", "QUALITY_CHECK": "submit" if f"{a.video_id}.mp4" in have else "render"}
    out({"ok": True, "restored": sorted(restored)[:30], "state": rec.state.value if rec else "?",
         "next_step": nxt.get(rec.state.value if rec else "", "check state")})
    return 0


def cmd_reconcile(ctx: Ctx, a) -> int:
    """Uploaded videos -> Drive Archive; SCHEDULED -> PUBLISHED once public; optional promotion."""
    done = []
    for rec in ctx.store.all():
        if rec.state in (State.SCHEDULED, State.PUBLISHED) and rec.youtube_video_id:
            try:
                _archive(ctx, rec, done)
            except Exception as e:  # noqa: BLE001
                log_error(ctx.store, "archive", str(e), rec.video_id, "WARNING")
        if rec.state == State.SCHEDULED and rec.youtube_video_id:
            st = ctx.youtube.video_status(rec.youtube_video_id)
            if st and st["status"].get("privacyStatus") == "public" and st["status"].get("uploadStatus") == "processed":
                r2 = ctx.store.transition(rec.video_id, State.SCHEDULED, State.PUBLISHED, rec.version,
                                          published_at=st["snippet"].get("publishedAt", iso(utcnow())))
                done.append({"video_id": rec.video_id, "state": "PUBLISHED"})
                if ctx.s.promotion_enabled and not ctx.s.dry_run:
                    from studio.youtube.promotion import bluesky
                    try:
                        uri = bluesky.post(ctx.s.bluesky_handle, r2.title,
                                           _watch_url(rec.video_id, rec.youtube_video_id),
                                           [t for t in r2.tag_list][:3])
                        done[-1]["bluesky"] = uri
                    except Exception as e:  # noqa: BLE001
                        log_error(ctx.store, "bluesky", str(e), rec.video_id, "WARNING")
        elif rec.state in (State.REJECTED, State.EXPIRED) and rec.drive_file_id and "moved" not in rec.notes:
            ctx.external_write(f"move {rec.drive_file_id} to 05_Rejected",
                               lambda r=rec: ctx.drive.move(r.drive_file_id, "rejected"))
            ctx.store.update_fields(rec.video_id, rec.version, notes=(rec.notes + " moved").strip())
            done.append({"video_id": rec.video_id, "moved": "05_Rejected"})
    out({"ok": True, "changes": done})
    return 0


def cmd_reddit_drafts(ctx: Ctx, a) -> int:
    from studio.youtube.promotion import reddit_drafts
    rec = ctx.store.get(a.video_id)
    md = reddit_drafts.render(rec.video_id, _watch_url(rec.video_id, rec.youtube_video_id or "PENDING"),
                              reddit_drafts.load(a.file))
    p = WORK / rec.video_id / f"{rec.video_id}_reddit_drafts.md"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(md)
    ctx.external_write(f"upload {p.name} to 04_Published",
                       lambda: ctx.drive.upload(p, "published", "text/markdown"))
    out({"ok": True, "file": str(p)})
    return 0


def register(sub) -> None:
    p = sub.add_parser("submit"); p.add_argument("--video-id", required=True); p.add_argument("--metadata", required=True)
    p.add_argument("--review", required=True); p.add_argument("--video")
    p = sub.add_parser("checkpoint"); p.add_argument("--video-id", required=True)
    p = sub.add_parser("restore"); p.add_argument("--video-id", required=True)
    sub.add_parser("reconcile")
    p = sub.add_parser("reddit-drafts"); p.add_argument("--video-id", required=True); p.add_argument("--file", required=True)


def _watch_url(video_id: str, yt_id: str) -> str:
    """Shorts get /shorts/ links; long videos the normal watch URL (bug: long videos got /shorts/)."""
    return f"https://www.youtube.com/watch?v={yt_id}" if is_long(video_id) else f"https://youtube.com/shorts/{yt_id}"


def _checks_summary(video_id: str, qr: dict) -> dict:
    """One-line QC/licence/playlist status for the approval email (Apps Script shows it as-is)."""
    tj = WORK / video_id / "timings.json"
    rq = json.loads(tj.read_text()).get("qc", {}) if tj.exists() else {}
    a, v = rq.get("audio_qc") or {}, rq.get("video_qc") or {}
    am = a.get("measured", {})
    attributions = rq.get("attributions", [])
    unlicensed = [x.get("file") for x in attributions if not x.get("license")]
    cap = (am.get("captions") or {}).get("timing", "unknown")
    return {"video_qc": "pass" if v.get("pass") else ("FAIL" if v else "not run"),
            "audio_qc": "pass" if a.get("pass") else ("FAIL" if a else "not run"),
            "loudness": f"{am.get('integrated_lufs')} LUFS / {am.get('true_peak_dbtp')} dBTP" if am else "",
            "captions": cap, "asr_wer": am.get("asr_wer"),
            "licences": "all assets licensed" if not unlicensed else f"MISSING licence: {unlicensed[:3]}",
            "playlist": (qr.get("playlist") or {}).get("title", "none")}