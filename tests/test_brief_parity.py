"""The browser and Python brief gates agree: same briefs, same problems, same finalised prompts."""
import copy
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from studio.content import creative

ROOT = Path(__file__).resolve().parents[1]
ANCHOR = "Flat vector illustration in deep navy and warm amber with thick rounded outlines and soft grain"
HERO = "a small round robot courier with a yellow antenna and a blue visor"


def prompt(extra="", n=70):
    return f"{ANCHOR}. {HERO}. Colours: navy #1B2A49 and amber #FFB400. {' '.join(['detail'] * n)} {extra}".strip()


def good():
    return {"format": "short", "storyboard": [{"scene": 1}, {"scene": 2}],
            "visual_plan": {"concept": "A robot courier carries a packet.", "arc": ["curious", "relieved"], "style": {"medium": "vector"},
                            "palette": [{"name": "navy", "hex": "#1B2A49"}, {"name": "amber", "hex": "#FFB400"}, {"name": "cream", "hex": "#FFF4D6"}],
                            "recurring": [{"name": "courier", "description": HERO}], "composition": "Middle third.", "style_anchor": ANCHOR},
            "scenes": [{"n": i, "narration": "Line.", "shot": "wide", "motion": "zoom_in", "continuity": ["courier"], "prompt": prompt(), "avoid": "no text"} for i in (1, 2)],
            "thumbnail": {"prompt": prompt("Bold focal point."), "title_words": "IP ADDRESS", "why": "x"}}


def variants():
    v = {"good": good()}
    b = good(); b["scenes"][0]["prompt"] = "A robot."; v["short prompt"] = b
    b = good(); b["scenes"][1]["prompt"] = prompt('The sign says "HELLO".'); v["quoted"] = b
    b = good(); b["scenes"][0]["prompt"] = prompt("hyper-detailed glowing neon 8k"); v["ai look"] = b
    b = good(); b["scenes"][0]["prompt"] = f"{ANCHOR}. {HERO}. " + " ".join(["detail"] * 70); v["no hex"] = b
    b = good(); b["scenes"][0]["prompt"] = prompt().replace(HERO, "a robot"); v["recurring missing"] = b
    b = good(); b["scenes"][1]["continuity"] = ["ghost"]; v["ghost"] = b
    b = good(); b["scenes"][0]["motion"] = "spin"; v["bad motion"] = b
    b = good(); b["thumbnail_prompts"] = ["a", "b"]; v["two thumbs"] = b
    b = good(); b["thumbnail"]["title_words"] = "ONE TWO THREE FOUR"; v["title words"] = b
    b = good(); b["thumbnail"]["prompt"] = prompt('Text "WOW"'); v["thumb quoted"] = b
    b = good(); b["storyboard"] = [{"scene": 1}]; v["storyboard count"] = b
    b = good(); b["visual_plan"]["arc"] = ["one"]; v["arc count"] = b
    b = good(); b["visual_plan"]["palette"] = [{"name": "x", "hex": "red"}]; v["bad palette"] = b
    b = good(); b["visual_plan"]["style_anchor"] = "short"; v["short anchor"] = b
    b = good(); del b["visual_plan"]; v["no plan"] = b
    b = good(); b["scenes"] = []; v["no scenes"] = b
    b = good(); b["scenes"][0]["avoid"] = ""; v["empty avoid"] = b
    return v


def run_js(cases, style):
    code = ("const B=require(%r);const c=JSON.parse(require('fs').readFileSync(0,'utf8'));"
            "const out={};for(const k of Object.keys(c)){out[k]={problems:B.check(c[k],c.__style),final:B.finalize(c[k])};}"
            "console.log(JSON.stringify(out));") % str(ROOT / "web" / "briefcheck.js")
    r = subprocess.run(["node", "-e", code], input=json.dumps({**cases, "__style": style}), capture_output=True, text=True, timeout=60, check=True)
    return json.loads(r.stdout)


@pytest.mark.skipif(shutil.which("node") is None, reason="node not available")
@pytest.mark.parametrize("style", ["flat_vector_editorial", "realistic_photo"])
def test_browser_and_python_gates_give_the_same_problems(style):
    cases = variants()
    js = run_js({k: v for k, v in cases.items()}, style)
    for name, brief in cases.items():
        py = creative.check_v3(copy.deepcopy(brief), style)
        assert sorted(js[name]["problems"]) == sorted(py), name


@pytest.mark.skipif(shutil.which("node") is None, reason="node not available")
def test_browser_and_python_finalize_give_the_same_prompts():
    cases = {"good": good()}
    js = run_js(cases, "flat_vector_editorial")["good"]["final"]
    py = creative.finalize(copy.deepcopy(good()))
    assert [s["prompt"] for s in js["scenes"]] == [s["prompt"] for s in py["scenes"]]
    assert js["image_prompts"] == py["image_prompts"] and js["thumbnail_prompts"] == py["thumbnail_prompts"]
    assert js["thumbnail"]["prompt"] == py["thumbnail"]["prompt"] and js["background_prompts"] == py["background_prompts"] == []
