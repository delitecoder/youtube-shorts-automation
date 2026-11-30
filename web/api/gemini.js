// Vercel serverless function: Gemini for the dashboard. The API key lives only in Vercel's environment.
// Vercel env vars: GEMINI_API_KEY (required), OWNER_EMAIL (required: the only Google account allowed),
// GEMINI_MODEL (optional, default below). The caller's Google token is checked against OWNER_EMAIL,
// so nobody else can spend the key by calling this URL.
const DEFAULT_MODEL = "gemini-2.5-flash";
const TASKS = {
  ask: (x) => `You help a solo YouTube creator who makes technology explainers (Shorts and long videos). Answer briefly and practically.\n\nQuestion: ${x}`,
  topics: (x) => `Suggest 3 video topics for a technology-explainer YouTube channel. For each: a one-line topic, one sentence on why viewers would care, and whether it suits a Short or a long video. Context from the creator: ${x || "none"}`,
  hook: (x) => `Write 3 opening lines (first 2 seconds) for a technology video about: ${x}. Each must be a specific claim or question a viewer can check. No filler phrases.`,
  title_description: (x) => `Write a YouTube title (max 100 characters, main keyword early) and a description (2 short paragraphs, then 3-5 hashtags) for this video. Reply exactly as:\nTITLE: ...\nDESCRIPTION: ...\n\n${x}`,
};

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  const key = process.env.GEMINI_API_KEY, owner = (process.env.OWNER_EMAIL || "").toLowerCase().trim();
  if (!key || !owner) return res.status(503).json({ error: "Gemini is not set up yet: add GEMINI_API_KEY and OWNER_EMAIL in Vercel settings" });
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) return res.status(401).json({ error: "Sign in first" });
  try {
    const who = await fetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", { headers: { Authorization: auth } });
    if (!who.ok) return res.status(401).json({ error: "Your sign-in expired; sign in again" });
    const email = (((await who.json()).user || {}).emailAddress || "").toLowerCase();
    if (email !== owner) return res.status(403).json({ error: "Only the channel owner can use Gemini here" });
  } catch (e) {
    return res.status(502).json({ error: "Could not check your sign-in" });
  }
  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  const make = TASKS[body.task];
  if (!make) return res.status(400).json({ error: "Unknown request type" });
  const prompt = make(String(body.input || "").slice(0, 4000));
  const model = process.env.GEMINI_MODEL || DEFAULT_MODEL;
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { temperature: 0.7, maxOutputTokens: 900 } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const status = r.status === 429 ? 429 : 502;
    return res.status(status).json({ error: status === 429 ? "Gemini's free limit is used up for now; try again later" : "Gemini could not answer right now" });
  }
  const text = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map((p) => p.text || "").join("").trim();
  return res.status(200).json({ text: text || "Gemini returned no answer; try rephrasing." });
};
