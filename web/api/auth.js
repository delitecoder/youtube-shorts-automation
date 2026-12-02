// Vercel serverless function: keeps the owner signed in (Google OAuth authorization-code flow).
//
// Why: a browser-only Google token lasts 1 hour and cannot be refreshed, so the dashboard used to log out
// every hour. Here the page sends a one-time code (popup sign-in); this function swaps it for a refresh token,
// encrypts it (AES-256-GCM, key derived from GOOGLE_CLIENT_SECRET) and keeps it in an httpOnly cookie that page
// scripts cannot read. The page asks /api/auth?action=token for a fresh 1-hour access token whenever it needs one.
//
// Needs ONE Vercel environment variable: GOOGLE_CLIENT_SECRET (Google Cloud → Credentials → the Web client).
// Optional: GOOGLE_CLIENT_ID (defaults to the public client id sent by the page). Without the secret every
// action answers 501 {configured:false} and the page falls back to the old browser-only sign-in.
// Tokens and secrets are never logged.
const crypto = require("crypto");

const COOKIE = "studio_rt";
const MAX_AGE = 180 * 24 * 3600;                 // Google refresh tokens for a published app do not expire on a timer
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const CLIENT_RE = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/;

function key(secret) {
  return Buffer.from(crypto.hkdfSync("sha256", Buffer.from(secret), Buffer.from("studio-dashboard"), Buffer.from("refresh-cookie"), 32));
}
function seal(secret, obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(secret), iv);
  const body = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url");
}
function open(secret, text) {
  try {
    const raw = Buffer.from(String(text || ""), "base64url");
    if (raw.length < 29) return null;
    const d = crypto.createDecipheriv("aes-256-gcm", key(secret), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8"));
  } catch (e) { return null; }
}
function readCookie(req) {
  const m = String(req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? m[1] : "";
}
function setCookie(res, value, maxAge) {
  res.setHeader("Set-Cookie", `${COOKIE}=${value}; Path=/api; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`);
}
function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}
async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") { try { return JSON.parse(req.body); } catch (e) { return {}; } }
  const chunks = []; for await (const c of req) chunks.push(c);
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch (e) { return {}; }
}
async function google(url, params, fetchImpl) {
  const r = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString() });
  let data = {}; try { data = await r.json(); } catch (e) {}
  return { ok: r.ok, status: r.status, data };
}

async function handler(req, res, fetchImpl = globalThis.fetch) {
  const secret = process.env.GOOGLE_CLIENT_SECRET || "";
  const action = String((req.query && req.query.action) || new URL(req.url, "http://x").searchParams.get("action") || "");
  if (!secret) return send(res, 501, { configured: false });
  // Same-origin page calls only: a custom header cannot be sent cross-site without a CORS pre-flight we never allow.
  if (req.method === "POST" && req.headers["x-studio"] !== "1") return send(res, 403, { error: "forbidden" });

  if (action === "exchange" && req.method === "POST") {
    const body = await readBody(req);
    const clientId = process.env.GOOGLE_CLIENT_ID || String(body.client_id || "");
    if (!CLIENT_RE.test(clientId) || typeof body.code !== "string" || body.code.length > 2048) return send(res, 400, { error: "bad request" });
    const r = await google(TOKEN_URL, { code: body.code, client_id: clientId, client_secret: secret,
      redirect_uri: "postmessage", grant_type: "authorization_code" }, fetchImpl);
    if (!r.ok || !r.data.access_token) return send(res, 401, { error: (r.data && r.data.error) || "exchange failed" });
    const prev = open(secret, readCookie(req));
    const refresh = r.data.refresh_token || (prev && prev.c === clientId ? prev.r : "");
    if (refresh) setCookie(res, seal(secret, { r: refresh, c: clientId }), MAX_AGE);
    return send(res, 200, { access_token: r.data.access_token, expires_in: r.data.expires_in || 3600, kept: !!refresh });
  }

  if (action === "token" && req.method === "GET") {
    const s = open(secret, readCookie(req));
    if (!s || !s.r) return send(res, 401, { error: "no session" });
    const r = await google(TOKEN_URL, { refresh_token: s.r, client_id: s.c, client_secret: secret, grant_type: "refresh_token" }, fetchImpl);
    if (!r.ok || !r.data.access_token) {
      if (r.data && r.data.error === "invalid_grant") setCookie(res, "", 0);    // revoked or expired: start over
      return send(res, 401, { error: (r.data && r.data.error) || "refresh failed" });
    }
    return send(res, 200, { access_token: r.data.access_token, expires_in: r.data.expires_in || 3600 });
  }

  if (action === "signout" && req.method === "POST") {
    const s = open(secret, readCookie(req));
    if (s && s.r) await google(REVOKE_URL, { token: s.r }, fetchImpl).catch(() => null);
    setCookie(res, "", 0);
    return send(res, 200, { ok: true });
  }
  return send(res, 405, { error: "unsupported" });
}

module.exports = handler;
module.exports.handler = handler;
module.exports._seal = seal;
module.exports._open = open;
