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


def test_new_scene_techniques_are_valid_and_neighbours_must_differ():
    brief = {"scenes": [
        {"narration": "Billions of devices.", "graphic": {"type": "kinetic", "words": ["Billions", "online"]}},
        {"narration": "Each has an address.", "graphic": {"type": "exploded", "layers": ["Home", "Router", "Device"]}},
        {"narration": "Names become numbers.", "graphic": {"type": "flow", "nodes": ["Name", "DNS", "IP"]}},
        {"narration": "Packets travel.", "graphic": {"type": "flow", "nodes": ["Phone", "Router"]}},
    ]}
    msgs = graphics.problems(brief)
    assert not any("must be one of" in m for m in msgs)
    assert any("scene 4: same graphic type as scene 3" in m for m in msgs)
    assert "kinetic" in graphics.ALLOWED and "exploded" in graphics.ALLOWED and "flow" in graphics.ALLOWED


def test_new_techniques_render_their_elements():
    from studio.video import hyperframes as hf
    h, js = hf._visual(0, {"type": "kinetic", "words": ["Billions", "online"]}, 0.0, 4.0, "#22d3ee", {})
    assert 'class="kinetic"' in h and 's0k1' in h and len(js) == 2
    h, js = hf._visual(1, {"type": "exploded", "layers": ["Home", "Router", "Device"]}, 4.0, 4.0, "#22d3ee", {})
    assert h.count('class="slab"') == 3 and len(js) == 6
    h, js = hf._visual(2, {"type": "flow", "nodes": ["Name", "DNS", "IP"]}, 8.0, 4.0, "#22d3ee", {})
    assert 'id="s2p"' in h and h.count('class="fnode"') == 3 and any('"#s2p"' in j and "y:200" in j for j in js)
