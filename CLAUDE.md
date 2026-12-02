# DeliteCoder video studio — operating rules for Claude Code

**Read `rules.md` first, every session (interactive and scheduled).** It is the owner's operating contract
and wins over everything below except the Hard rules. Edit `rules.md` only with the owner's explicit
authorisation in chat (a hook blocks edits otherwise; `tests/test_rules_file.py` pins its hash).
Resuming? The SessionStart hook prints the durable checkpoint; trust it over memory (docs/RECOVERY.md).

## Hard rules (never break)
- **Nothing is uploaded or published without the owner's Publish click in the dashboard** (rules.md §6.1), or the
  approver's authenticated email reply (`APPROVED VIDEO-…`). Silence, errors and timeouts are never approval.
  This session has no YouTube write permission; only the owner's Apps Script / Cloud Run publisher does,
  after re-validating the approval. Never work around it. `studio approve` is read-only.
- Never change `DRY_RUN`, `UPLOAD_ENABLED`, `PUBLICATION_ENABLED`, `PROMOTION_ENABLED` without explicit
  authorisation in chat. Never enable paid APIs or infrastructure.
- Public repo: never print, log, email or commit secrets, `.env`, OAuth files, keys, tokens or personal
  emails (commit as `delitecoder@users.noreply.github.com`). Never ask for credentials in chat.
- Never force-push, rewrite history, or delete Drive / Sheets / YouTube data, except an archived video
  deleted after 30 days when the owner has set "Delete archived videos" to Automatic (rules.md §11.10).
- Never edit or deploy the deployed Apps Script. Changes go in `apps_script/` with a `SCRIPT_VERSION` bump
  and a CHANGELOG entry; the owner is emailed and deploys it.
- Existing Drive videos are never edited, converted or re-encoded.
- Per day: one English Short and one English long video. No Tamil versions. Topics come only from the
  owner's Drive `Content` sheet (rules.md §11); automatic discovery is off. Stop when no content row
  exists for the day.
- No AI video-generation models for daily videos; every video must be original (`studio plan` /
  `studio novelty` block reuse of a hook, script, scene sequence or animation code).
- Deterministic work is Python (`python -m studio …`); subagents only for research, writing and review.
- Every video runs the rules.md §13 quality loop. The advisor (Opus) is the executive producer: it plans the whole
  process and decides at every gate, and the main session executes with the named subagents: create → validate →
  creative-director score + checklist → advisor gate → fixers → re-check until 100 → render → re-score →
  seo-strategist until 100.

## Where things are
| What | Where |
|---|---|
| Daily + long-form runbook, usage budget, resume safety net | docs/OPERATIONS.md |
| Architecture, modules, data contract | docs/ARCHITECTURE.md, docs/MIGRATION_INVENTORY.md |
| Model routing (which agent, which model) | docs/MODEL_ROUTING.md, config/models.yaml |
| Audio / video systems and QC gates | docs/AUDIO_SYSTEM.md, docs/VIDEO_SYSTEM.md |
| Analytics, experiments, playlists | docs/ANALYTICS.md |
| Recovery, security | docs/RECOVERY.md, docs/SECURITY.md |
| Path-scoped coding rules | .claude/rules/*.md |

## Development
- Tests: `PYTHONPATH=src python -m pytest -q` (all mocked; `-m "not slow"` skips real renders).
- Keep `src/studio/youtube/approval/gate.py` and `apps_script/approval_watcher.gs` in sync.
- Config lives in `config/*.yaml`; protected flags can never be set from YAML (the loader rejects them).
- Update `docs/IMPLEMENTATION_STATUS.md` and `docs/CHANGELOG.md` after meaningful changes.
- Finish runs with a 5-line summary: item, state, title, warnings, next step.
