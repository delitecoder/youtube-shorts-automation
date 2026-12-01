import pytest

from studio.content import creative, graphics, settings

GOOD = {"format": "short", "visual_mode": "graphics", "narration": "One.\n\nTwo.\n\nThree.", "scenes": [
    {"narration": "One.", "graphic": {"type": "question", "question": "Why?"}},
    {"narration": "Two.", "graphic": {"type": "stat", "value": "255", "label": "max"}},
    {"narration": "Three.", "graphic": {"type": "diagram", "nodes": ["a", "b"]}}]}


def test_graphics_gates():
    assert graphics.problems(GOOD) == []
    bad = {"scenes": [{"narration": "x", "graphic": {"type": "stat", "value": "1"}}, {"narration": "y", "graphic": {"type": "nope"}}]}
    msgs = " | ".join(graphics.problems(bad))
    assert "missing ['label']" in msgs and "must be one of" in msgs
    same = {"scenes": [{"narration": str(i), "graphic": {"type": "question", "question": "q"}} for i in range(4)]}
    assert any("different graphic types" in m for m in graphics.problems(same))
    assert graphics.problems({}) and graphics.problems({"scenes": [{"narration": "", "graphic": {"type": "question", "question": "q"}}]})


def test_storyboard_follows_the_spoken_lines_and_falls_back_to_the_words():
    units = ["One.", "Two sentences. Right here.", "Three."]
    sb = graphics.storyboard_from_brief(GOOD, units, "short", "How things work")
    assert [s["visual"]["type"] for s in sb["scenes"]] == ["question", "stat", "diagram"]
    assert sb["format"] == "short" and sb["scenes"][1]["narration"] == "Two sentences. Right here."
    bare = graphics.storyboard_from_brief({"scenes": []}, ["First line. Second line.", "Solo."], "short", "t")
    assert bare["scenes"][0]["visual"]["type"] == "bullets" and bare["scenes"][1]["visual"]["type"] == "title"


def test_graphics_brief_needs_no_picture_prompts():
    brief = dict(GOOD, seo={"title_options": ["How it works"], "hashtags": ["#Shorts"], "tags": ["a"], "description": "d"}, hooks=["hook"])
    assert creative.check_brief(brief, "flat_vector_editorial", None, require_v3=True) == []
    fin = creative.finalize(brief)
    assert fin["image_prompts"] == [] and fin["thumbnail_prompts"] == []


def test_visual_mode_setting():
    assert settings.load({})["visual_mode"] == "graphics"
    assert settings.load({"visual_mode": "images"})["visual_mode"] == "images"
    with pytest.raises(ValueError):
        settings.load({"visual_mode": "video"})


def test_robotic_voice_is_never_used_silently(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from studio.audio import tts
    from studio.content import polish

    def boom(*a, **k):
        raise RuntimeError("API key not valid")
    monkeypatch.setattr(tts, "synthesize_all", boom)
    ctx = SimpleNamespace(s=SimpleNamespace(tts_provider="x", tts_fallbacks=()), store=None)
    import dataclasses
    monkeypatch.setattr(dataclasses, "replace", lambda s, **k: SimpleNamespace(**{**vars(s), **k}))
    with pytest.raises(polish.NaturalVoiceUnavailable):
        polish.synth_voice(ctx, ["hello"], tmp_path)


def test_compact_style_is_used_for_content_videos():
    sb = graphics.storyboard_from_brief(GOOD, ["One.", "Two.", "Three."], "short", "t")
    assert sb["compact"] is True and sb["style"]["captions"] == "underline"


LONG = {"format": "long", "visual_mode": "graphics", "scenes": [
    {"chapter": "The hook", "beats": [{"narration": "One.", "graphic": {"type": "question", "question": "q"}},
                                      {"narration": "Two.", "graphic": {"type": "stat", "value": "4", "label": "x"}}]},
    {"chapter": "The middle", "beats": [{"narration": "Three.", "graphic": {"type": "diagram", "nodes": ["a", "b"]}}]},
    {"chapter": "The end", "beats": [{"narration": "Four.", "graphic": {"type": "title", "headline": "End"}}]}]}


def test_long_brief_beats_chapters_and_voice_units():
    from studio.content import polish
    assert [b["narration"] for b in creative.beats_of(LONG)] == ["One.", "Two.", "Three.", "Four."]
    assert [b.get("chapter") for b in creative.beats_of(LONG)] == ["The hook", None, "The middle", "The end"]
    assert polish.voice_units(LONG) == ["One.", "Two.", "Three.", "Four."]
    assert graphics.problems(LONG) == []
    sb = graphics.storyboard_from_brief(LONG, polish.voice_units(LONG), "long", "t")
    assert sb["format"] == "long" and [s.get("chapter") for s in sb["scenes"]] == ["The hook", None, "The middle", "The end"]


def test_chapter_text_for_the_description():
    from studio.cli.commands.content import _chapter_text
    chs = [(0.0, "The hook"), (45.0, "The middle"), (100.0, "The end")]
    text = _chapter_text("A description.", chs)
    assert text.startswith("\n\nChapters:\n0:00 The hook\n0:45 The middle\n1:40 The end")
    assert _chapter_text("Has 0:00 chapters\n0:00 Intro", chs) == ""            # never added twice
    assert _chapter_text("x", chs[:2]) == ""                                       # YouTube needs at least three
    assert _chapter_text("x", [(0.0, "a"), (5.0, "b"), (30.0, "c")]) == ""         # each chapter at least 10 s


def test_tts_budget_reads_and_writes_the_sheet_in_batches():
    from studio.audio.tts import TTSBudget

    class Store:
        reads = writes = 0
        def get_config(self, k, d):
            Store.reads += 1
            return "100"
        def set_config(self, k, v):
            Store.writes += 1
            self.last = v
    st = Store()
    b = TTSBudget(st, 1000)
    for _ in range(40):
        b.reserve(10)                      # a long video: 40 clips
    assert Store.reads == 1 and Store.writes <= 2         # was 3+ calls per clip, over the Sheets quota
    b.flush()
    assert st.last == "500"                # 100 already used + 400 reserved
