"""Insights: the Python and browser implementations give identical results, and the rules hold."""
import json
import shutil
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from studio.content import insights

ROOT = Path(__file__).resolve().parents[1]
NOW = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)
TITLES = ["How UPI payments settle", "Why caches make apps fast", "Kubernetes explained simply", "What is a load balancer",
          "How DNS works in 60 seconds", "Why your app is slow", "Database indexes explained", "How OTP delivery works"]


def fixture(n=60):
    vids = []
    for i in range(n):
        pub = NOW - timedelta(days=10 + i * 3, hours=(i * 5) % 24)
        short = i % 2 == 0
        vids.append({"id": f"v{i:03d}", "title": f"{TITLES[i % len(TITLES)]} {i}", "published": pub.isoformat().replace("+00:00", "Z"),
                     "duration_s": 45 if short else 480, "views": (i * 37) % 900 + (400 if short else 100),
                     "avg_view_pct": (60 + i % 20) if i % 5 else None})
    return vids


def run_js(videos):
    code = ("const I=require(%r);const v=JSON.parse(require('fs').readFileSync(0,'utf8'));"
            "const s=I.summarize(v.videos,v.now);console.log(JSON.stringify({s,f:I.findings(s)}));") % str(ROOT / "web" / "insights.js")
    r = subprocess.run(["node", "-e", code], input=json.dumps({"videos": videos, "now": int(NOW.timestamp() * 1000)}),
                       capture_output=True, text=True, timeout=60, check=True)
    return json.loads(r.stdout)


@pytest.mark.skipif(shutil.which("node") is None, reason="node not available")
@pytest.mark.parametrize("n", [3, 8, 20, 60])
def test_python_and_browser_agree(n):
    vids = fixture(n)
    py_s = insights.summarize(vids, NOW)
    js = run_js(vids)
    assert js["f"] == insights.findings(py_s)
    assert json.loads(json.dumps(py_s)) == js["s"]


def test_too_few_videos_says_so_and_never_guesses():
    f = insights.findings(insights.summarize(fixture(3), NOW))
    assert len(f) == 1 and f[0].startswith("Not enough data yet")


def test_new_videos_and_missing_views_are_not_compared():
    vids = fixture(10)
    vids[0]["published"] = (NOW - timedelta(days=2)).isoformat()
    vids[1]["views"] = None
    s = insights.summarize(vids, NOW)
    assert s["total"] == 10 and s["compared"] == 8


def test_unknown_retention_is_left_out_not_counted_as_zero():
    vids = fixture(40)
    for v in vids:
        v["avg_view_pct"] = None
    s = insights.summarize(vids, NOW)
    assert s["formats"]["short"]["median_pct"] is None
    assert not any("watch" in line for line in insights.findings(s))


def test_findings_name_the_better_format_with_sample_sizes():
    s = insights.summarize(fixture(60), NOW)
    f = insights.findings(s)
    assert f[0].startswith(("Shorts get more views", "Long videos get more views")) and "(30 and 30 videos)" in f[0]
    assert any(line.startswith("Your best video is") for line in f)


def test_format_is_taken_from_duration_with_180_second_limit():
    assert insights.format_of({"duration_s": 180}) == "short"
    assert insights.format_of({"duration_s": 181}) == "long"
    assert insights.format_of({"format": "long"}) == "long"
    assert insights.format_of({}) == "unknown"
