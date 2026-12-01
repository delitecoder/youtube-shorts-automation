# Scheduled task prompt: owner content flow (on-demand + daily)

The dashboard cannot start Claude directly (no server, no Claude credentials in the browser). "Make a video
now" writes `requests/req-*.json` to Drive; this task runs every 15 minutes from 06:00 to 22:00 IST and
picks it up. Most runs find nothing to do and stop within a minute.

```
Owner content run (fresh cloud session). Read rules.md and CLAUDE.md first; follow section 11.
1. cd youtube-shorts-automation (clone if missing), git pull --ff-only, python -m pip install -q -r requirements.txt.
2. PYTHONPATH=src python -m studio content-status. If its "in_window" is false (outside the owner's Claude window set in the dashboard), STOP at once.
   Then content-requests. If "next" is "done for today", "no content row today" or "waiting for owner resources", and there is no
   pending request, and topic suggestions were saved today: STOP now with one line. Do nothing else.
3. On-demand request: content-request-claim --id <file> (gives it a date and a Content row), then steps 4-5
   for that date and format; finish with content-request-update --status done (or failed + note).
4. Script (only if the day has no researched brief for the format; a Gemini quick draft does not count): content-context (owner feedback and channel insights, use both; a Short's script must fit short_word_budget words, i.e. short_max_seconds); content-style; researcher (Haiku) verifies facts;
   storywriter (Sonnet) writes the storyboard and creative package (SEO, hooks, thumbnail_prompts,
   image_prompts, narration); Opus reviews direction. content-brief-save --style <style> --format <f>.
   This notifies the owner which images and voice to upload.
5. Build (only if resource/<date>/ has images and a voice, or voice is Automatic, and no video yet):
   content-build --format <f>. It cleans the voice, renders, uploads to Drive videos/ and queues a draft.
   Never upload to YouTube; the owner presses Publish in the app.
6. Once a day (first run after the window opens): content-insights; content-learn; read channel analytics of past videos and save 2-3
   topic suggestions with content-suggestions-save (each: topic, description, kind short|long).
7. Never change flags, never print key values, never edit code or rules.md during the run.
End with a five-line summary: item, state, title, warnings, next step.
```
