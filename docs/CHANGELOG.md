# Changelog

## 2026-12-03 — Scheduled run keeps going in Motion graphics mode
- `content-status` checks each format (Short and long) and the visuals choice: Motion graphics needs no pictures,
  so the run builds instead of waiting; a made long video no longer hides the missing Short. New `todo`/`visuals`.
- `content-brief-save` enforces a graphic per scene when Motion graphics is on.

## 2026-12-02 — Advisor manages the whole video process
- rules.md 13.1/13.2 (owner-authorised): the advisor (Opus) is the executive producer; it writes the production plan
  (steps, subagents, direction, limits, token plan) and decides at every gate. The main session executes with the
  named subagents. `config/models.yaml`: `advisor_production`.

## 2026-12-02 — quality loop (rules.md §13)
- Strict per-video loop: Explore → Create → Validate → Score → Refine → Check → repeat to 100 → render → re-score → SEO to 100.
- Advisor runs on Opus and makes the run's token plan (cut effort, never quantity).
- New agents: creative-director (score, checklist, suggestions) and seo-strategist (internal + external keywords, SEO score).

## 2026-12-02 — dashboard redesign
- New visual system (DESIGN.md): owner palette with roles (plum structure, pink primary, orange needs-you), dark mode,
  calm cards, one primary action per task, two-column Home and side rail on desktop.
- States: skeleton loading, page-level error with Try again, busy buttons (no double submit), error toasts,
  toasts no longer cover buttons, sticky Save settings, readable "last checked" times, no overlapping refreshes.

## 2026-12-02 — dashboard stays signed in
- Server sign-in (`web/api/auth.js`): authorization-code flow, refresh token encrypted (AES-256-GCM) in an httpOnly
  cookie, access token renewed 5 min before expiry and on return to the tab, 401 → renew once → retry.
  Needs `GOOGLE_CLIENT_SECRET` on Vercel (docs/SETUP.md); without it: one-click re-sign-in, no consent screen.

## 2026-12-01 (reference study) — editing style learned from three reference Shorts
- Installed the official Remotion agent skills (`.claude/skills/remotion-*`).
- `scripts/study_video.py`: downloads a video (on the owner's computer, YouTube blocks cloud IPs), cuts it into timestamped frames and contact
  sheets, measures shots, palette and motion, and deletes the downloaded file. Tests in `tests/test_study_video.py`.
- `docs/REFERENCE_STUDY.md` (frame-by-frame findings) and `rules.md` section 12 (measurable editing rules; hash test updated).
- The content videos now use a light "paper" look (HyperFrames `PAPER` palette + `CSS_PAPER`, Remotion cards): warm off-white canvas, near-black
  text, one accent, calm motion. Storywriter instructions follow section 12.

## 2026-12-01 (motion graphics) — HyperFrames + Remotion, no pictures needed
- **Visuals option:** per video (day panel) and default (Settings): Motion graphics or My pictures. In graphics mode the brief has one
  `graphic` per scene (question, stat, diagram, timeline, comparison, bullets, code) drawn from the script; no picture prompts, uploads or
  image checks. `content-build --visuals graphics|images`; images mode is unchanged.
- **Renderers:** HyperFrames draws the scenes, captions and transitions (compact look: smaller type, still background, captions clear of
  YouTube's buttons); Remotion (`renderer/remotion`, installs with `npm ci --prefix renderer/remotion`) draws the title card, end card and
  thumbnail; ffmpeg joins them with the voice and effects. Remotion's licence is free for individuals and companies of up to 3 people.
- **Natural voice only:** if Google and Edge voices fail the build stops with a clear message instead of using the robotic offline voice.
- Viewer-behaviour notes used for the design: one idea per scene, a visual change every few seconds, short high-contrast captions in the
  middle of the frame, still backgrounds so motion goes only where the explanation is, length around 35 to 50 s.

## 2026-12-01 (finished video) — natural voice, words on screen, effects, automatic thumbnail
- **Natural voice:** `content-build` now uses Google Chirp 3 HD (en-IN), then Edge, then offline Kokoro, one clip per scene with a short
  pause, so each picture changes exactly when its line starts (`content/polish.py`).
- **Words on screen:** karaoke captions (spoken word lit) and a title chip, burned in with ffmpeg/libass, placed clear of YouTube's buttons.
- **Effects:** a soft whoosh at each scene change and a pop at the start, from the owner's Earshot library when `runtime/library/sfx`
  has a manifest (synced from Drive `References/SFX`), otherwise generated; sound is levelled to about -14 LUFS.
- **Thumbnail:** made automatically (the owner's `thumb*` picture or scene 1, with the title words), uploaded to Drive `thumbnails/`
  and set on the queued video; the Videos tab shows it on the card.

## 2026-12-01 (run report fixes) — length limit, free voice, preview
- **Length limit:** new setting `short_max_s` (default 60 s, Settings: "Longest Short"). `content-context` gives the writer the word budget
  (2.4 words per second, 144 words for 60 s); `content-brief-save` rejects a longer Short script; `content-build` refuses a voice longer than
  the limit (+2 s) before rendering. The Voice script box shows "N words, about S seconds" while you type.
- **Free voice:** `_auto_voice` creates its `tts` folder (and `synthesize_all` creates its output folder), and downloads the Kokoro model with
  `scripts/fetch_kokoro.sh` when a fresh container lacks it.
- **Preview in the dashboard:** the player streams the Drive file through the service worker (`/drive-stream/<id>`, Range supported), so it
  starts at once and can seek; if streaming fails it downloads with a percentage and labels the file video/mp4.

## 2026-12-01 (later) — planned, consistent image prompts; one thumbnail; voice switch; thumbnail maker
- **Brief v3:** Claude plans the whole video first (`visual_plan`: concept, mood arc, palette with hex values, style anchor, recurring
  characters, composition) and then writes one detailed card per scene (shot, camera move, 60 to 300 word prompt, avoid line).
  Written for Nano Banana: scenes 2 and on use scene 1 as the reference image. Checked by `creative.check_v3`; mirrored in
  `web/briefcheck.js` (parity test). Prompts must repeat each recurring element word for word, name palette colours with their hex
  values, contain the style anchor, carry no text, and avoid the words that make images look machine-made.
- **Looks designed, not generated:** illustrated styles only by default (12 recipes: flat vector, paper cut-out, riso, linocut, ...);
  photographic and 3D styles are opt-in. One subject, empty space, one light direction, characters as simple shapes.
- **One thumbnail**, picture only. The Videos tab has a thumbnail maker: your picture + 1 to 3 title words, saved as a JPEG to Drive.
- Plan screen: plan card with palette swatches, a card per scene with an upload slot that ticks, copy buttons, tip on using scene 1
  as the reference. Old one-line briefs offer "Make prompts detailed" (Gemini rewrites from the storyboard, passes the same gates).
- **Voice per video:** My recording or Automatic (saved to `resource/<date>/day.json`); the camera move of each scene is used by the build.

## 2026-12-01 — requests open a day at once; channel data in the app
- **Request a video** now adds the Content row, creates `resource/<date>/` and opens that day in Plan with upload, record and steps.
  "Get image prompts now" (Gemini, needs the saved key) writes a quick draft `brief-draft-<format>.json`; Claude's researched brief replaces it.
- **Channel tab** reads every video on the channel (Data API + per-video Analytics) and shows findings with their sample sizes
  (Shorts vs long, best weekday and time band, words in top titles, best and weakest video). Saved to Drive `insights.json`.
  Rules are in `studio/content/insights.py` and mirrored in `web/insights.js` (parity test). Too few videos says so; missing metrics are unknown, never 0.
- **Feedback** is written to `learnings.json` at once and shown on Home as "will apply to your next video"; `content-learn` keeps the applied flag.
- CLI: `content-insights` (whole-channel audit to `insights_audit.json`), `content-context` (owner feedback + channel insights for the brief),
  `content-request-claim` keeps the app's date.

## 2026-11-30 (later) — configure from the dashboard
- Settings now holds: reminder time, hours before and email; Claude's working window (narrow only, inside 6 am to 10 pm IST,
  optional weekdays only); video defaults (format, usual publish time, YouTube category, default tags, description footer);
  and the Gemini key. All saved to Drive `settings.json` (the key to `gemini_key.json`, never shown again).
- `reminders.gs` (2026.11.30-2) reads the slot, hours and email from `settings.json`.
- `content-status` reports `in_window`; runs outside the owner's window stop at once. `content-build` applies the default
  tags, description footer and category. The Gemini function reads the key from the owner's own Drive with the caller's token.

## 2026-11-30 — owner content flow, publish queue, app-click approval
- Content sheet queue with 5-hour reminders, daily style rule (never repeats), feedback to learnings, 30-day archive.
- Voice cleanup: dead air removed, loudness -16 LUFS. Resource-to-video assembly with ffmpeg.
- Publish screen: edit title, description, tags, thumbnail and schedule. Publish uploads private with a scheduled
  publish time. Upload failures go to manual review, never retried. Custom thumbnails need phone verification;
  a thumbnail problem keeps the uploaded video and offers Retry thumbnail.
- rules.md §6.1 and CLAUDE.md: the owner's Publish click is the approval (owner authorised in chat). Email approval still valid.
- Dashboard publish check (studio/youtube/approval/dashboard.py) with a parity test against web/publish.js.
- Storywriter creative package (SEO, hooks, thumbnail prompts) checked by studio/content/creative.py.

## 2026-11-30 — Stickman Video Director removed
- Removed the stickman figure, the story world (cast, locations, camera), the paper look and the
  `paper-story` style. Thumbnails are now plain title cards.
- Removed the import of SFX and music from the Stickman Video Director repo (`studio import-audio`,
  `studio/audio/library.py`). Sound falls back to Drive `References/SFX` and `References/Music` (synced by
  `sync-library`) or the procedural sound.
- Storyboard visual types are now: title, bullets, code, diagram, stat, comparison, timeline, question,
  image, custom, three.
- Requirements: `psutil` declared (imported by the resource probe).

## 2026-11-29 — voice, viewer connection, visual novelty
- Voice: ElevenLabs (Indian-English narrator) → Google en-IN Chirp 3 HD → Edge → Kokoro, whole-video fallback.
- Scripts talk to the viewer (you/your), no read-aloud speaker tags; Shorts fully animated with per-scene SFX.
- Visual memory: repeated pictures across videos block submit; `frames` shows the closest earlier video.
- Earshot SFX import categories aligned with the library; louder default SFX cues.
- `watch` skill (claude-watch, MIT) vendored for reference-video idea mining; patched for captions-only fallback
  when YouTube refuses the download and free local transcription.

## 2026-11-28 — studio rebuild
- Package `src/ytauto` → `src/studio` (modular domains; `python -m ytauto` kept as a shim). Backup branch
  `archive/pre-rebuild-20261128-0237`.
- YAML config, model router, JSON logs, usage ledger, resource probe, durable sha256-verified checkpoints,
  Claude Code guard hooks.
- Audio: cue sheet with reasons, 4 stereo stems, dialogue-anchored mix, mastering, audio QC, ASR WER,
  speech-aligned captions.
- Video: QC (decode / black / frozen / resolution / sync), render manifest + cache, style registry with novelty.
- Editorial: topic gate, research contract (fact ids, status, access dates), schema-2 scene contract.
- Intelligence: content-memory originality gate, VideoFacts (unknown ≠ 0), controlled experiments,
  playlists, notification templates.
- Apps Script 2026.11.28-1 (owner deploys): category default, playlists, checks line, honest webhook status.
- rules.md rewritten (owner-authorised), concise CLAUDE.md, 20 agents, project skills, docs.
