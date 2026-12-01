import importlib.util
import json
import shutil
import subprocess
from pathlib import Path

import pytest

SPEC = importlib.util.spec_from_file_location("study_video", Path(__file__).resolve().parents[1] / "scripts" / "study_video.py")
sv = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(sv)

pytestmark = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not available")


def make_clip(path: Path):
    # two colour blocks of 3 s each: one hard cut at 3 s
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=360x640:d=3:r=30", "-f", "lavfi", "-i",
                    "color=c=blue:s=360x640:d=3:r=30", "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v]", "-map", "[v]", "-pix_fmt", "yuv420p", str(path)], check=True)


def test_video_id():
    assert sv.video_id("https://youtube.com/shorts/DLND-0I2FmM?si=abc") == "DLND-0I2FmM"
    assert sv.video_id("https://www.youtube.com/watch?v=j03DsSVIjDQ&t=3") == "j03DsSVIjDQ"


def test_sample_times_hook_is_denser_than_body():
    ts = sv.sample_times(10.0)
    assert ts[:12] == [i / 4 for i in range(12)] and ts[12:15] == [3.0, 4.0, 5.0]


def test_a_clip_becomes_frames_sheets_and_metrics(tmp_path):
    clip = tmp_path / "clip.mp4"
    make_clip(clip)
    out = tmp_path / "study"
    m = sv.process_video(clip, out, {"url": "x"})
    assert m["cuts"] == 1 and 2.9 <= m["cut_times_s"][0] <= 3.1 and m["shots"] == 2 and 2.5 <= m["avg_shot_s"] <= 3.5
    assert (out / "frames").is_dir() and any((out / "frames").glob("cut_*.jpg"))
    assert (out / "sheets" / "sheet_01.jpg").exists()
    data = json.loads((out / "metrics.json").read_text())
    assert data["per_second"][0]["palette"] and data["per_second"][0]["brightness"] >= 0


def test_the_downloaded_video_is_deleted_completely(tmp_path, monkeypatch):
    made = {}

    def fake_fetch(url, workdir):
        v = workdir / "video.mp4"
        make_clip(v)
        made["dir"] = workdir
        return v, {"url": url}
    monkeypatch.setattr(sv, "fetch", fake_fetch)
    res = sv.fetch_and_study("https://youtube.com/shorts/TESTVIDEO01", tmp_path / "out")
    assert res["video_deleted"] is True and not made["dir"].exists()
    assert (tmp_path / "out" / "TESTVIDEO01" / "metrics.json").exists()
    assert not list((tmp_path / "out").rglob("*.mp4"))        # no video file anywhere in the kept output


def test_a_blocked_download_is_reported_and_leaves_nothing(tmp_path, monkeypatch):
    monkeypatch.setattr(sv, "fetch", lambda url, wd: (_ for _ in ()).throw(RuntimeError("download failed: Sign in to confirm you're not a bot")))
    code = sv.main(["https://youtube.com/shorts/BLOCKED0001", "--out", str(tmp_path / "o")])
    assert code == 1
