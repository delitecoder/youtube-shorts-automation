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
  brief: (x) => `You are a creative director for a solo technology-explainer YouTube channel. From this JSON (topic, notes, format) write the visual and title package. Reply with ONLY a JSON object, no prose, with these keys: "title_options" (3 strings, each 100 characters or fewer, main keyword early), "hooks" (3 strings, each a specific claim or question for the first 2 seconds, no filler phrases), "thumbnail_prompts" (3 strings, each a complete image-generator prompt with a different composition and at most one big word), "image_prompts" (6 to 10 strings, one per scene, each a complete image-generator prompt in one consistent visual style), "background_prompts" (2 strings). Never invent numbers or quotes.\n\n${x}`,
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

  const prompt = make(String(body.input || "").slice(0, 4000));
  const model = process.env.GEMINI_MODEL || DEFAULT_MODEL;
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: body.task === "brief" ? { temperature: 0.8, maxOutputTokens: 2400, responseMimeType: "application/json" } : { temperature: 0.7, maxOutputTokens: 900 } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const status = r.status === 429 ? 429 : 502;
    const bad = r.status === 400 || r.status === 403;
    return res.status(bad ? 400 : status).json({ error: r.status === 429 ? "Gemini's free limit is used up for now; try again later"
      : bad ? "Gemini rejected the saved key. Save a valid key in Settings." : "Gemini could not answer right now" });
  }
  const text = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map((p) => p.text || "").join("").trim();
  return res.status(200).json({ text: text || "Gemini returned no answer; try rephrasing." });
};
