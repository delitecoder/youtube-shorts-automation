# Changelog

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
