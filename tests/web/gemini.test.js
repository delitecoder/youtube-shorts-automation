/* Unit test of web/api/gemini.js with a fake fetch. Prints JSON {passed, failed}. */
const handler = require("../../web/api/gemini.js");
const ROOT = "1DrkaYk2eLFrR87ERSIWMVzlVlwct-m2V";
const results = []; const check = (n, ok, d) => results.push({ name: n, ok: !!ok, detail: d });
let geminiCalls = [];
let listing = ["gemini-2.5-flash", "gemini-3-flash", "gemini-3-flash-image", "gemini-3-flash-lite", "gemini-3-flash-preview"];
let retired = new Set(), answer = null, failWith = null;
function mkFetch({ email = "owner@example.com", driveHasKey = true, geminiStatus = 200, errorBody = null } = {}) {
  geminiCalls = [];
  return async (url, opts = {}) => {
    const res = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (url.includes("/drive/v3/about")) return opts.headers.Authorization === "Bearer good" ? res(200, { user: { emailAddress: email } }) : res(401, {});
    if (url.includes("/drive/v3/files?")) return res(200, { files: driveHasKey && decodeURIComponent(url).includes(ROOT) ? [{ id: "k1" }] : [] });
    if (url.includes("/drive/v3/files/k1")) return res(200, { key: "SECRET-KEY-123" });
    if (url.includes("generativelanguage") && url.includes("/models?")) return res(200, { models: listing.map((n) => ({ name: "models/" + n, supportedGenerationMethods: ["generateContent"] })).concat([{ name: "models/embedding-001", supportedGenerationMethods: ["embedContent"] }]) });
    if (url.includes("generativelanguage")) {
      const model = decodeURIComponent(url.split("/models/")[1].split(":")[0]);
      geminiCalls.push({ url, model, headers: opts.headers, body: JSON.parse(opts.body) });
      if (retired.has(model)) return res(404, { error: { message: `models/${model} is not found for API version v1beta` } });
      if (failWith) return res(failWith.status, failWith.body);
      if (geminiStatus !== 200) return res(geminiStatus, errorBody || {});
      return res(200, answer || { candidates: [{ content: { parts: [{ text: "Hello" }] }, finishReason: "STOP" }] });
    }
    throw new Error("unexpected " + url);
  };
}
function call(body, headers = { authorization: "Bearer good" }, method = "POST") {
  return new Promise((resolve) => { const out = { code: 0, body: null }; handler({ method, headers, body }, { status(c) { out.code = c; return this; }, json(b) { out.body = b; resolve(out); } }); });
}
(async () => {
  delete process.env.GEMINI_API_KEY; delete process.env.OWNER_EMAIL;
  global.fetch = mkFetch();
  let r = await call({ task: "ask", input: "hi", root: ROOT });
  check("reads the key from the owner's Drive and answers", r.code === 200 && r.body.text === "Hello" && geminiCalls[0].headers["x-goog-api-key"] === "SECRET-KEY-123");
  check("the key is never returned", !JSON.stringify(r.body).includes("SECRET"));
  r = await call({ task: "ask", input: "hi", root: ROOT }, {});
  check("no sign-in is refused", r.code === 401);
  r = await call({ task: "ask", input: "hi", root: ROOT }, { authorization: "Bearer bad" });
  check("expired sign-in is refused", r.code === 401);
  global.fetch = mkFetch({ driveHasKey: false });
  r = await call({ task: "ask", input: "hi", root: ROOT });
  check("no saved key gives a setup message, not an error page", r.code === 503 && r.body.error.includes("Settings"));
  global.fetch = mkFetch();
  r = await call({ task: "ask", input: "hi", root: "../etc/passwd" });
  check("a malformed folder id is ignored", r.code === 503 && geminiCalls.length === 0);
  r = await call({ task: "brief", input: JSON.stringify({ topic: "UPI" }), root: ROOT });
  check("brief task asks Gemini for JSON only", r.code === 200 && geminiCalls.at(-1).body.generationConfig.responseMimeType === "application/json" && ["visual_plan", "style_anchor", "recurring", "Exactly one thumbnail", "Nano Banana"].every((k) => geminiCalls.at(-1).body.contents[0].parts[0].text.includes(k)));
  r = await call({ task: "ask", input: "hi", root: ROOT });
  check("other tasks are not forced to JSON", !geminiCalls.at(-1).body.generationConfig.responseMimeType);
  r = await call({ task: "nope", input: "x", root: ROOT });
  check("unknown task is rejected", r.code === 400);
  r = await call({ task: "ask" }, undefined, "GET");
  check("GET is rejected", r.code === 405);
  global.fetch = mkFetch();
  process.env.OWNER_EMAIL = "someone@else.com";
  r = await call({ task: "ask", input: "hi", root: ROOT });
  check("optional OWNER_EMAIL check blocks other accounts", r.code === 403 && geminiCalls.length === 0);
  delete process.env.OWNER_EMAIL;
  global.fetch = mkFetch({ geminiStatus: 429 });
  r = await call({ task: "ask", input: "hi", root: ROOT });
  check("free limit is explained", r.code === 429 && r.body.error.includes("limit"));
  global.fetch = mkFetch({ geminiStatus: 400, errorBody: { error: { message: "API key not valid. Please pass a valid API key." } } });
  r = await call({ task: "ask", input: "hi", root: ROOT });
  check("a rejected key tells the owner to save a valid one", r.code === 400 && r.body.error.includes("valid key"));
  global.fetch = mkFetch({ geminiStatus: 403, errorBody: { error: { message: "denied" } } });
  r = await call({ task: "ask", input: "hi", root: ROOT });
  check("a 403 also points at the key", r.code === 400 && r.body.error.includes("valid key"));
  global.fetch = mkFetch({ geminiStatus: 400, errorBody: { error: { message: "Invalid JSON payload received." } } });
  r = await call({ task: "ask", input: "hi", root: ROOT });
  check("a 400 that is not about the key shows Google's real reason, not a key blame", r.code === 502 && r.body.error.includes("error 400") && r.body.error.includes("Invalid JSON payload") && !r.body.error.includes("valid key"));
  global.fetch = mkFetch({ geminiStatus: 500, errorBody: { error: { message: "Internal error" } } });
  r = await call({ task: "ask", input: "hi", root: ROOT });
  check("an upstream failure names its status and message", r.code === 502 && r.body.error.includes("error 500: Internal error"));
  // model discovery: newest stable flash, not image/lite/preview, and a retired model is replaced
  delete process.env.GEMINI_MODEL; retired = new Set(); failWith = null; answer = null;
  global.fetch = mkFetch();
  r = await call({ task: "ask", input: "hi", root: ROOT, __fresh: true });
  check("the model is discovered, not fixed: the newest stable flash is used", r.code === 200 && geminiCalls.at(-1).model === "gemini-3-flash");
  listing = ["gemini-2.5-flash", "gemini-4-flash", "gemini-4-flash-lite"]; retired = new Set(["gemini-3-flash"]);
  global.fetch = mkFetch();
  r = await call({ task: "ask", input: "hi", root: ROOT });
  check("a retired model (404) is replaced by a fresh lookup and the request succeeds", r.code === 200 && geminiCalls.length === 2 && geminiCalls[0].model === "gemini-3-flash" && geminiCalls[1].model === "gemini-4-flash");
  process.env.GEMINI_MODEL = "my-pinned-model"; global.fetch = mkFetch();
  r = await call({ task: "ask", input: "hi", root: ROOT });
  check("GEMINI_MODEL in Vercel pins the model", geminiCalls.at(-1).model === "my-pinned-model");
  delete process.env.GEMINI_MODEL; retired = new Set();
  // answers that are not text
  answer = { promptFeedback: { blockReason: "SAFETY" } }; global.fetch = mkFetch();
  r = await call({ task: "ask", input: "hi", root: ROOT });
  check("a blocked answer says why", r.code === 502 && r.body.error.includes("SAFETY"));
  answer = { candidates: [{ content: { parts: [{ text: "{\"half\":" }] }, finishReason: "MAX_TOKENS" }] }; global.fetch = mkFetch();
  r = await call({ task: "brief", input: "{}", root: ROOT });
  check("a plan cut off for length is reported, not passed on as broken JSON", r.code === 502 && r.body.error.includes("ran out of room"));
  answer = null; global.fetch = mkFetch();
  const long = JSON.stringify({ topic: "UPI", storyboard: Array.from({ length: 6 }, (_, i) => ({ scene: i, dialogue: "x".repeat(900) })) });
  r = await call({ task: "brief", input: long, root: ROOT });
  const sent = geminiCalls.at(-1).body.contents[0].parts[0].text;
  check("a long storyboard reaches Gemini whole (limit 12000, not 4000)", sent.includes(long.slice(-200)) && geminiCalls.at(-1).body.generationConfig.maxOutputTokens === 16384);
  const failed = results.filter((x) => !x.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed })); process.exit(failed.length ? 1 : 0);
})();
