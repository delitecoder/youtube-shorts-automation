from pathlib import Path

from PIL import Image

from studio.content import polish


def test_voice_units_follow_the_script_paragraphs():
    brief = {"narration": "One line.\n\nTwo lines. Right.", "scenes": [{"narration": "x"}, {"narration": "y"}]}
    assert polish.voice_units(brief) == ["One line.", "Two lines. Right."]
    assert polish.voice_units({"scenes": [{"narration": "a"}, {"narration": "b"}]}) == ["a", "b"]


def test_timings_share_a_recording_by_word_count():
    t = polish.timings_from_words(["a b", "c d e f"], 12.0)
    assert round(t[0]["end"], 2) == 4.0 and round(t[1]["end"], 2) == 12.0 and t[1]["start"] == t[0]["end"]


def test_captions_light_each_word_and_start_with_a_title_chip():
    timings = [{"start": 0.0, "speech_end": 2.0, "end": 2.35}, {"start": 2.35, "speech_end": 4.0, "end": 4.35}]
    ass = polish.make_ass(["Hello there friend.", "Second line."], timings, 1080, 1920, "ip address")
    assert "PlayResY: 1920" in ass and "IP ADDRESS" in ass and ass.count("Dialogue:") >= 3 and "\\k" in ass
    assert "Hello" in ass and "Second" in ass


def test_thumbnail_is_a_small_jpeg_of_the_right_shape(tmp_path):
    pic = tmp_path / "p.png"
    Image.new("RGB", (1200, 900), "#336699").save(pic)
    out = polish.make_thumbnail(pic, "why caches win", tmp_path / "t.jpg", (1280, 720))
    im = Image.open(out)
    assert im.size == (1280, 720) and im.format == "JPEG" and Path(out).stat().st_size < 1_900_000


def test_title_words_fall_back_to_the_first_words_of_the_title():
    assert polish.title_words_for({}, "How do devices find each other") == "How do devices"
    assert polish.title_words_for({"thumbnail": {"title_words": "IP ADDRESS?"}}, "x") == "IP ADDRESS?"
