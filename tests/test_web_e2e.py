"""Dashboard end to end in headless Chromium against a fake Google API (tests/web/e2e.js)."""
import json
import shutil
import socket
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
CHROME = Path("/opt/pw-browsers/chromium")


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.mark.skipif(shutil.which("node") is None or not CHROME.exists(), reason="node/chromium not available")
def test_dashboard_flows_end_to_end():
    port = _free_port()
    srv = subprocess.Popen([sys.executable, "-m", "http.server", str(port)], cwd=ROOT / "web",
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        r = subprocess.run(["node", str(ROOT / "tests" / "web" / "e2e.js"), f"http://localhost:{port}/"],
                           capture_output=True, text=True, timeout=180,
                           env={"NODE_PATH": "/opt/node22/lib/node_modules", "PATH": "/usr/bin:/bin:/opt/node22/bin"})
        report = json.loads(r.stdout or "{}")
        assert r.returncode == 0 and not report.get("failed"), report
    finally:
        srv.terminate()


@pytest.mark.skipif(shutil.which("node") is None, reason="node not available")
def test_gemini_function_reads_key_from_owner_drive_and_never_leaks_it():
    r = subprocess.run(["node", str(ROOT / "tests" / "web" / "gemini.test.js")], capture_output=True, text=True, timeout=60)
    report = json.loads(r.stdout or "{}")
    assert r.returncode == 0 and not report.get("failed"), report or r.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not available")
def test_video_streamer_answers_range_requests():
    r = subprocess.run(["node", str(ROOT / "tests" / "web" / "sw.test.js")], capture_output=True, text=True, timeout=60)
    report = json.loads(r.stdout or "{}")
    assert r.returncode == 0 and not report.get("failed"), report or r.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not available")
def test_auth_function_keeps_the_owner_signed_in_and_never_exposes_the_refresh_token():
    r = subprocess.run(["node", str(ROOT / "tests" / "web" / "auth.test.js")], capture_output=True, text=True, timeout=60)
    report = json.loads(r.stdout or "{}")
    assert r.returncode == 0 and not report.get("failed"), report or r.stderr
