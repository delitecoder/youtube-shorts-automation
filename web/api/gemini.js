// Vercel serverless function: Gemini for the dashboard.
// The API key is NOT in the repo or the page. Order of lookup:
//   1. GEMINI_API_KEY in Vercel's environment (optional), else
//   2. gemini_key.json in the owner's private Drive Studio folder, read with the CALLER'S own Google token.
// A stranger's token cannot read the owner's folder, so only the owner can use the key. OWNER_EMAIL (optional)
// adds a second check. The key is never returned or logged.
const DEFAULT_MODEL = "gemini-2.5-flash";
const TASKS = {
  ask: (x) => `You help a solo YouTube creator who makes technology explainers (Shorts and long videos). Answer briefly and practically.\n\nQuestion: ${x}`,
  topics: (x) => `Suggest 3 video topics for a technology-explainer YouTube channel. For each: a one-line topic, one sentence on why viewers would care, and whether it suits a Short or a long video. Context from the creator: ${x || "none"}`,
  hook: (x) => `Write 3 opening lines (first 2 seconds) for a technology video about: ${x}. Each must be a specific claim or question a viewer can check. No filler phrases.`,
  brief: (x) => `You are the creative director for a solo technology-explainer YouTube channel. The images are made in Google's Nano Banana (Gemini image model) from plain-English paragraphs, and scenes 2 and on use scene 1 as the reference image, so the whole video needs one consistent look. The images must look designed, not generated: choose ONE illustrated style (flat vector editorial, paper cut-out collage, whiteboard marker sketch, pixel art, isometric illustration, risograph print, blueprint diagram, linocut, sticker collage or retro poster; never photorealistic or 3D), flat or simply shaded shapes, a small palette used the same way in every scene, ONE subject per scene, lots of clean empty space, the same line weight and light direction everywhere, characters as simple shapes without visible hands or detailed faces. Never use hype words (hyper-detailed, 8k, masterpiece, cinematic, glowing, neon, intricate, epic, stunning) and never ask for text in a scene image. If a "problems" list is included, fix every item. From this JSON (topic, notes, format, and sometimes the existing storyboard) PLAN the video first, then write one detailed card per scene. Reply with ONLY a JSON object, no prose, with these keys:
"title_options" (3 strings, each 100 characters or fewer),
"hooks" (2 strings, a specific claim or question for the first 2 seconds, no filler phrases),
"storyboard" (one entry per scene: scene, time, purpose, dialogue; copy the given storyboard if there is one, otherwise write 5 to 7 scenes for a Short or 10 to 14 for a long video),
"visual_plan": {"concept" (one sentence), "arc" (the mood of each scene, one entry per scene), "style": {"medium","lighting","line","texture","detail"}, "palette" (3 to 5 of {"name","hex" as #RRGGBB}), "recurring" (characters or objects that appear in several scenes: {"name","description"}; the description is copied word for word into every prompt that uses it), "composition" (rules for the frame; keep the top 12% and bottom 18% of a vertical frame free), "style_anchor" (one sentence of at least 20 characters that starts every scene prompt)},
"scenes" (one per storyboard scene: "n","time","purpose","narration","shot" (framing, subject position, foreground, middle, background, action, props),"motion" (one of zoom_in, zoom_out, pan_left, pan_right),"continuity" (names from recurring),"prompt" (60 to 300 words: the style_anchor, then subject, composition, background, lighting, palette colours by name and hex, level of detail; no words or text in the picture),"avoid" (one line)),
"thumbnail": {"prompt" (60 to 300 words, picture only, one focal point readable at phone size, room for the title words),"title_words" (1 to 3 words),"why"}.
Exactly one thumbnail. Never invent numbers or quotes.\n\n${x}`,
  title_description: (x) => `Write a YouTube title (max 100 characters, main keyword early) and a description (2 short paragraphs, then 3-5 hashtags) for this video. Reply exactly as:\nTITLE: ...\nDESCRIPTION: ...\n\n${x}`,
};
const ID_RE = /^[A-Za-z0-9_-]{10,80}$/;

async function driveKey(auth, root) {
  if (!ID_RE.test(String(root || ""))) return "";
  const q = encodeURIComponent(`name='gemini_key.json' and '${root}' in parents and trashed=false`);
  const list = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`, { headers: { Authorization: auth } });
  if (!list.ok) return "";
  const file = ((await list.json()).files || [])[0];
  if (!file) return "";
  const media = await fetch(`https://www.googleapis.com/drive/v3/files/${file.id}?alt=media`, { headers: { Authorization: auth } });
  if (!media.ok) return "";
  try { return String((await media.json()).key || "").trim(); } catch (e) { return ""; }
}

// The model name is not fixed: Google retires models. Ask the API which Gemini models can generate text and use the newest
// stable "flash" one (cached for an hour). GEMINI_MODEL in Vercel's environment overrides this.
let modelCache = { name: "", at: 0 };
const UNSUITABLE = /(lite|image|tts|live|audio|embedding|robotics|computer|thinking|exp|preview|latest|vision)/;
async function pickModel(key, force) {
  if (process.env.GEMINI_MODEL) return process.env.GEMINI_MODEL;
  if (!force && modelCache.name && Date.now() - modelCache.at < 3600e3) return modelCache.name;
  try {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": key } });
    if (r.ok) {
      const names = (((await r.json()).models) || []).filter((m) => (m.supportedGenerationMethods || []).includes("generateContent")).map((m) => String(m.name).replace(/^models\//, ""));
      const version = (n) => parseFloat((n.match(/^gemini-(\d+(?:\.\d+)?)/) || [0, "0"])[1]);
      const stable = names.filter((n) => /^gemini-\d+(\.\d+)?-flash$/.test(n)).sort((a, b) => version(b) - version(a));
      const pick = stable[0] || names.filter((n) => /^gemini-/.test(n) && /flash/.test(n) && !UNSUITABLE.test(n)).sort().pop() || names.filter((n) => /^gemini-/.test(n) && !UNSUITABLE.test(n)).sort().pop();
      if (pick) { modelCache = { name: pick, at: Date.now() }; return pick; }
    }
  } catch (e) { /* fall back below */ }
  return modelCache.name || DEFAULT_MODEL;
}
async function generate(key, model, prompt, cfg) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: cfg }),
  });
  return { r, j: await r.json().catch(() => ({})) };
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) return res.status(401).json({ error: "Sign in first" });
  let email = "";
  try {
    const who = await fetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", { headers: { Authorization: auth } });
    if (!who.ok) return res.status(401).json({ error: "Your sign-in expired; sign in again" });
    email = (((await who.json()).user || {}).emailAddress || "").toLowerCase();
  } catch (e) {
    return res.status(502).json({ error: "Could not check your sign-in" });
  }
  const owner = (process.env.OWNER_EMAIL || "").toLowerCase().trim();
  if (owner && email !== owner) return res.status(403).json({ error: "Only the channel owner can use Gemini here" });

  let body = {};
  try { body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {}; } catch (e) { return res.status(400).json({ error: "Bad request" }); }
  const make = TASKS[body.task];
  if (!make) return res.status(400).json({ error: "Unknown request type" });

  let key = process.env.GEMINI_API_KEY || "";
  if (!key) { try { key = await driveKey(auth, body.root); } catch (e) { key = ""; } }
  if (!key) return res.status(503).json({ error: "Gemini is not set up yet. Open Settings and save your Gemini key." });

  const isBrief = body.task === "brief";
  const prompt = make(String(body.input || "").slice(0, isBrief ? 12000 : 4000));
  const cfg = isBrief ? { temperature: 0.8, maxOutputTokens: 16384, responseMimeType: "application/json" } : { temperature: 0.7, maxOutputTokens: 900 };
  let model = await pickModel(key, false);
  let { r, j } = await generate(key, model, prompt, cfg);
  const detail = (x) => String(((x || {}).error || {}).message || "").replace(/\s+/g, " ").slice(0, 200);
  if (!r.ok && (r.status === 404 || /not found|not supported|no longer available|deprecated/i.test(detail(j)))) {
    const next = await pickModel(key, true);          // the saved model name may be retired: look up what is available now
    if (next && next !== model) { model = next; ({ r, j } = await generate(key, model, prompt, cfg)); }
  }
  if (!r.ok) {
    const d = detail(j), keyBad = r.status === 401 || r.status === 403 || /api key/i.test(d);
    if (r.status === 429) return res.status(429).json({ error: "Gemini's free limit is used up for now; try again later" });
    if (keyBad) return res.status(400).json({ error: "Gemini rejected the saved key. Save a valid key in Settings." });
    return res.status(502).json({ error: `Gemini could not answer (error ${r.status}${d ? ": " + d : ""}).` });
  }
  const cand = (j.candidates || [])[0] || {};
  const text = ((cand.content || {}).parts || []).map((p) => p.text || "").join("").trim();
  if (!text) {
    const why = (j.promptFeedback || {}).blockReason || cand.finishReason || "no reason given";
    return res.status(502).json({ error: `Gemini declined to answer (${why}). Try rewording.` });
  }
  if (isBrief && cand.finishReason === "MAX_TOKENS") return res.status(502).json({ error: "Gemini ran out of room while writing the plan. Try again." });
  return res.status(200).json({ text });
};
