/* Channel insights from the owner's real YouTube data. Mirrors src/studio/content/insights.py exactly
 * (tests/test_insights_parity.py runs both on the same data). A missing metric is unknown (null), never 0.
 * A conclusion needs a minimum sample; too few videos says so instead of guessing. */
(function (root) {
  "use strict";
  const SHORT_MAX_SECONDS = 180, MIN_AGE_DAYS = 7, MIN_GROUP = 5, MIN_BUCKET = 3, MIN_TOTAL_FOR_TIMING = 15;
  const IST_MS = 5.5 * 3600e3;
  const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const BANDS = [["morning (6 am to noon)", 6, 12], ["afternoon (noon to 5 pm)", 12, 17], ["evening (5 pm to 10 pm)", 17, 22], ["late night (10 pm to 6 am)", 22, 30]];
  const STOP = new Set("this that with from your what when where which about have into over more than they their them will just like how why who the and for are you not but can all any one out get has was were its".split(" "));

  const num = (v) => (v === null || v === undefined || typeof v === "boolean" || Number.isNaN(Number(v)) ? null : Number(v));
  function median(a) { const s = a.slice().sort((x, y) => x - y), n = s.length, m = n >> 1; return n % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
  const med = (vals) => { const v = vals.filter((x) => x !== null); return v.length ? median(v) : null; };
  const fmt = (x) => Math.floor(x + 0.5).toLocaleString("en-US");
  function istParts(iso) { const t = new Date(iso).getTime() + IST_MS, d = new Date(t); return { ms: new Date(iso).getTime(), weekday: (d.getUTCDay() + 6) % 7, hour: d.getUTCHours() }; }
  function formatOf(v) {
    const d = num(v.duration_s);
    if (d !== null) return d <= SHORT_MAX_SECONDS ? "short" : "long";
    return v.format === "short" || v.format === "long" ? v.format : "unknown";
  }
  function band(hour) { const h = hour >= 6 ? hour : hour + 24; for (const [name, lo, hi] of BANDS) if (h >= lo && h < hi) return name; return BANDS[3][0]; }
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  function summarize(videos, nowMs) {
    const eligible = [];
    for (const v of videos) {
      const views = num(v.views); if (views === null) continue;
      const p = istParts(v.published);
      if (nowMs - p.ms < MIN_AGE_DAYS * 864e5) continue;
      eligible.push(Object.assign({}, v, { views, p, fmt: formatOf(v), pct: num(v.avg_view_pct) }));
    }
    const ranked = eligible.slice().sort((a, b) => (b.views - a.views) || cmp(a.title, b.title));
    const formats = {};
    for (const f of ["short", "long"]) {
      const g = eligible.filter((x) => x.fmt === f);
      formats[f] = { n: g.length, median_views: med(g.map((x) => x.views)), median_pct: med(g.map((x) => x.pct)), n_pct: g.filter((x) => x.pct !== null).length };
    }
    const wd = {}, bd = {};
    for (const x of eligible) { (wd[WEEKDAYS[x.p.weekday]] = wd[WEEKDAYS[x.p.weekday]] || []).push(x.views); (bd[band(x.p.hour)] = bd[band(x.p.hour)] || []).push(x.views); }
    const group = (o) => { const r = {}; for (const k of Object.keys(o)) r[k] = { n: o[k].length, median_views: median(o[k]) }; return r; };
    const quarter = Math.max(Math.floor(ranked.length / 4), 1), words = {};
    for (const x of ranked.slice(0, quarter)) {
      for (const w of new Set((x.title.toLowerCase().match(/[a-z][a-z0-9+#]{3,}/g) || []))) if (!STOP.has(w)) words[w] = (words[w] || 0) + 1;
    }
    const slim = (x) => ({ id: x.id, title: x.title, views: x.views });
    return {
      total: videos.length, compared: eligible.length,
      top: ranked.slice(0, 3).map(slim), bottom: ranked.length >= 6 ? ranked.slice(-3).map(slim) : [],
      formats, weekdays: group(wd), bands: group(bd),
      title_words: Object.keys(words).filter((w) => words[w] >= 3).sort((a, b) => (words[b] - words[a]) || cmp(a, b)).slice(0, 8),
    };
  }

  function findings(s) {
    const out = [];
    if (s.compared < MIN_GROUP) return [`Not enough data yet: ${s.compared} videos are old enough to compare. Findings start at ${MIN_GROUP}.`];
    const sh = s.formats.short, lo = s.formats.long;
    if (sh.n >= MIN_GROUP && lo.n >= MIN_GROUP) {
      const shortWins = sh.median_views >= lo.median_views;
      const [better, worse, bn, wn] = shortWins ? ["Shorts", "long videos", sh, lo] : ["Long videos", "Shorts", lo, sh];
      out.push(`${better} get more views: a median of ${fmt(bn.median_views)} against ${fmt(wn.median_views)} for ${worse} (${bn.n} and ${wn.n} videos).`);
      if (sh.n_pct >= MIN_GROUP && lo.n_pct >= MIN_GROUP) out.push(`Viewers watch ${fmt(sh.median_pct)}% of a Short and ${fmt(lo.median_pct)}% of a long video, on average.`);
    }
    if (s.compared >= MIN_TOTAL_FOR_TIMING) {
      const best = (o) => { const e = Object.entries(o).filter(([, v]) => v.n >= MIN_BUCKET); if (e.length < 2) return null; return e.reduce((a, b) => (b[1].median_views > a[1].median_views || (b[1].median_views === a[1].median_views && b[0] > a[0]) ? b : a)); };
      const d = best(s.weekdays); if (d) out.push(`${d[0]} uploads do best: a median of ${fmt(d[1].median_views)} views (${d[1].n} videos).`);
      const b = best(s.bands); if (b) out.push(`Videos published in the ${b[0]} do best: a median of ${fmt(b[1].median_views)} views (${b[1].n} videos).`);
    }
    if (s.title_words.length) out.push("Words that appear in your top titles: " + s.title_words.join(", ") + ".");
    if (s.top.length) out.push(`Your best video is "${s.top[0].title}" with ${fmt(s.top[0].views)} views. Make more like it.`);
    if (s.bottom.length) out.push(`Your weakest is "${s.bottom[s.bottom.length - 1].title}" with ${fmt(s.bottom[s.bottom.length - 1].views)} views. Change the topic or the opening next time.`);
    return out;
  }

  const api = { summarize, findings, formatOf };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.StudioInsights = api;
})(typeof window !== "undefined" ? window : globalThis);
