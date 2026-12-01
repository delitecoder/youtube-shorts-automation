/* Unit test of web/api/gemini.js with a fake fetch. Prints JSON {passed, failed}. */
const handler = require("../../web/api/gemini.js");
const ROOT = "1DrkaYk2eLFrR87ERSIWMVzlVlwct-m2V";
const results = []; const check = (n, ok, d) => results.push({ name: n, ok: !!ok, detail: d });
let geminiCalls = [];
function mkFetch({ email = "owner@example.com", driveHasKey = true, geminiStatus = 200 } = {}) {
  geminiCalls = [];
  return async (url, opts = {}) => {
    const res = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (url.includes("/drive/v3/about")) return opts.headers.Authorization === "Bearer good" ? res(200, { user: { emailAddress: email } }) : res(401, {});
    if (url.includes("/drive/v3/files?")) return res(200, { files: driveHasKey && decodeURIComponent(url).includes(ROOT) ? [{ id: "k1" }] : [] });
    if (url.includes("/drive/v3/files/k1")) return res(200, { key: "SECRET-KEY-123" });
    if (url.includes("generativelanguage")) { geminiCalls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) }); return geminiStatus === 200 ? res(200, { candidates: [{ content: { parts: [{ text: "Hello" }] } }] }) : res(geminiStatus, {}); }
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
  global.fetch = mkFetch({ geminiStatus: 400 });
  r = await call({ task: "ask", input: "hi", root: ROOT });
  check("a rejected key tells the owner to save a valid one", r.code === 400 && r.body.error.includes("valid key"));
  const failed = results.filter((x) => !x.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed })); process.exit(failed.length ? 1 : 0);
})();
