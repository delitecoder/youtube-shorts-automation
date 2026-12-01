"""Channel insights from the owner's real YouTube data: what is working and what to change.

Pure and deterministic. A missing metric is unknown (None) and is left out, never counted as 0. A conclusion needs a
minimum sample (rules.md 9): too few videos says so instead of guessing. web/insights.js mirrors this file;
tests/test_insights_parity.py runs both on the same data and requires identical output.
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from statistics import median

IST = timezone(timedelta(hours=5, minutes=30))
SHORT_MAX_SECONDS = 180
MIN_AGE_DAYS = 7          # younger videos are still collecting views; they are not compared
MIN_GROUP = 5             # videos per group before comparing groups
MIN_BUCKET = 3            # videos per weekday / time band
MIN_TOTAL_FOR_TIMING = 15
WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
BANDS = (("morning (6 am to noon)", 6, 12), ("afternoon (noon to 5 pm)", 12, 17),
         ("evening (5 pm to 10 pm)", 17, 22), ("late night (10 pm to 6 am)", 22, 30))
STOP = set("this that with from your what when where which about have into over more than they their them "
           "will just like how why who the and for are you not but can all any one out get has was were its".split())


def _num(v):
    return None if v is None or isinstance(v, bool) else float(v)


def parse_time(s: str) -> datetime:
    return datetime.fromisoformat(str(s).replace("Z", "+00:00")).astimezone(IST)


def format_of(v: dict) -> str:
    d = _num(v.get("duration_s"))
    if d is not None:
        return "short" if d <= SHORT_MAX_SECONDS else "long"
    return v.get("format") if v.get("format") in ("short", "long") else "unknown"


def _fmt(x: float) -> str:
    return f"{int(x + 0.5):,}"


def _med(values):
    vals = [x for x in values if x is not None]
    return median(vals) if vals else None


def _band(hour: int) -> str:
    h = hour if hour >= 6 else hour + 24
    for name, lo, hi in BANDS:
        if lo <= h < hi:
            return name
    return BANDS[-1][0]


def summarize(videos: list[dict], now: datetime) -> dict:
    """Group the channel's videos. Videos younger than MIN_AGE_DAYS or without a view count are not compared."""
    eligible = []
    for v in videos:
        views = _num(v.get("views"))
        if views is None:
            continue
        when = parse_time(v["published"])
        if now - when < timedelta(days=MIN_AGE_DAYS):
            continue
        eligible.append({**v, "views": views, "when": when, "fmt": format_of(v), "pct": _num(v.get("avg_view_pct"))})
    ranked = sorted(eligible, key=lambda x: (-x["views"], x["title"]))
    formats = {}
    for f in ("short", "long"):
        grp = [x for x in eligible if x["fmt"] == f]
        formats[f] = {"n": len(grp), "median_views": _med([x["views"] for x in grp]),
                      "median_pct": _med([x["pct"] for x in grp]), "n_pct": len([x for x in grp if x["pct"] is not None])}
    weekdays, bands = {}, {}
    for x in eligible:
        weekdays.setdefault(WEEKDAYS[x["when"].weekday()], []).append(x["views"])
        bands.setdefault(_band(x["when"].hour), []).append(x["views"])
    quarter = max(len(ranked) // 4, 1)
    words: dict[str, int] = {}
    for x in ranked[:quarter]:
        for w in set(re.findall(r"[a-z][a-z0-9+#]{3,}", x["title"].lower())):
            if w not in STOP:
                words[w] = words.get(w, 0) + 1
    return {
        "total": len(videos), "compared": len(eligible),
        "top": [{"id": x["id"], "title": x["title"], "views": x["views"]} for x in ranked[:3]],
        "bottom": [{"id": x["id"], "title": x["title"], "views": x["views"]} for x in ranked[-3:]] if len(ranked) >= 6 else [],
        "formats": formats,
        "weekdays": {k: {"n": len(v), "median_views": median(v)} for k, v in weekdays.items()},
        "bands": {k: {"n": len(v), "median_views": median(v)} for k, v in bands.items()},
        "title_words": sorted([w for w, c in words.items() if c >= 3], key=lambda w: (-words[w], w))[:8],
    }


def findings(s: dict) -> list[str]:
    """Plain sentences with their evidence. Each states the sample size so the owner can judge it."""
    out: list[str] = []
    if s["compared"] < MIN_GROUP:
        return [f"Not enough data yet: {s['compared']} videos are old enough to compare. Findings start at {MIN_GROUP}."]
    sh, lo = s["formats"]["short"], s["formats"]["long"]
    if sh["n"] >= MIN_GROUP and lo["n"] >= MIN_GROUP:
        better, worse, bn, wn = ("Shorts", "long videos", sh, lo) if sh["median_views"] >= lo["median_views"] else ("Long videos", "Shorts", lo, sh)
        out.append(f"{better} get more views: a median of {_fmt(bn['median_views'])} against {_fmt(wn['median_views'])} for {worse} "
                   f"({bn['n']} and {wn['n']} videos).")
        if sh["n_pct"] >= MIN_GROUP and lo["n_pct"] >= MIN_GROUP:
            out.append(f"Viewers watch {_fmt(sh['median_pct'])}% of a Short and {_fmt(lo['median_pct'])}% of a long video, on average.")
    if s["compared"] >= MIN_TOTAL_FOR_TIMING:
        days = [(k, v) for k, v in s["weekdays"].items() if v["n"] >= MIN_BUCKET]
        if len(days) >= 2:
            best = max(days, key=lambda kv: (kv[1]["median_views"], kv[0]))
            out.append(f"{best[0]} uploads do best: a median of {_fmt(best[1]['median_views'])} views ({best[1]['n']} videos).")
        bands = [(k, v) for k, v in s["bands"].items() if v["n"] >= MIN_BUCKET]
        if len(bands) >= 2:
            best = max(bands, key=lambda kv: (kv[1]["median_views"], kv[0]))
            out.append(f"Videos published in the {best[0]} do best: a median of {_fmt(best[1]['median_views'])} views ({best[1]['n']} videos).")
    if s["title_words"]:
        out.append("Words that appear in your top titles: " + ", ".join(s["title_words"]) + ".")
    if s["top"]:
        t = s["top"][0]
        out.append(f"Your best video is \"{t['title']}\" with {_fmt(t['views'])} views. Make more like it.")
    if s["bottom"]:
        b = s["bottom"][-1]
        out.append(f"Your weakest is \"{b['title']}\" with {_fmt(b['views'])} views. Change the topic or the opening next time.")
    return out
