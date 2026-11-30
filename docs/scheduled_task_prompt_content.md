# Scheduled task prompt: owner content flow (on-demand + daily)

The dashboard cannot start Claude directly (it has no server and holds no Claude credentials). Instead,
"Make a video now" writes `requests/req-*.json` to Drive, and this scheduled task checks Drive on a timer
(hourly is the shortest interval) and does the work. Paste the block below as the task prompt.

```
Owner content run (fresh cloud session). Read rules.md and CLAUDE.md first; follow section 11.
1. cd youtube-shorts-automation (clone if missing), git pull --ff-only, python -m pip install -q -r requirements.txt.
2. PYTHONPATH=src python -m studio content-status  -> follow "next".
3. On-demand: python -m studio content-requests. For each pending request: content-request-update --status working,
   then do steps 4-6 for its topic and kind, then content-request-update --status done (or failed with a note).
4. Script: python -m studio content-style; researcher (Haiku) verifies facts; storywriter (Sonnet) writes the
   storyboard and the creative package (SEO, hooks, thumbnail_prompts, image_prompts, narration lines);
   Opus reviews direction. Save with content-brief-save --style <style> --format short|long.
   python -m studio content-notify --text "Script ready for <date>: add images and voice in Plan".
5. Build only when resource/<date>/ has images and a voice (or voice setting is Automatic):
   python -m studio content-build --format short|long. It cleans the voice, renders, uploads to videos/
   and adds a draft to the publish queue. Never upload to YouTube; the owner publishes from the app.
6. python -m studio content-learn, then content-notify with one line on what changed from feedback.
7. Never change flags, never print key values, never edit code or rules.md during the run.
End with a five-line summary: item, state, title, warnings, next step.
```
