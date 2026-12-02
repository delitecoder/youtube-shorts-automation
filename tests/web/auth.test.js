/* Unit test of web/api/auth.js (server sign-in) with a fake Google token endpoint. Prints JSON {passed, failed}. */
const results = []; const check = (n, ok, d) => results.push({ name: n, ok: !!ok, detail: d });
const CLIENT = "294446816705-2dvcnk6rpvehsju90tb4ft763vnjl7p5.apps.googleusercontent.com";
function res() {
  return { statusCode: 0, headers: {}, body: "", setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body = b; } };
}
const req = (method, action, { cookie = "", body = null, studio = true } = {}) =>
  ({ method, url: `/api/auth?action=${action}`, query: { action }, headers: Object.assign({ cookie }, studio ? { "x-studio": "1" } : {}), body });
let calls = [];
function fakeFetch(map) {
  return async (url, opts) => { calls.push({ url, body: String(opts.body) });
    const [status, data] = map(url, new URLSearchParams(opts.body));
    return { ok: status < 300, status, json: async () => data }; };
}
(async () => {
  delete require.cache[require.resolve("../../web/api/auth.js")];
  delete process.env.GOOGLE_CLIENT_SECRET;
  const h = require("../../web/api/auth.js");
  let r = res(); await h(req("GET", "token"), r);
  check("not configured -> 501", r.statusCode === 501 && JSON.parse(r.body).configured === false, r.body);

  process.env.GOOGLE_CLIENT_SECRET = "test-secret-not-real";
  r = res(); await h(req("POST", "exchange", { body: { code: "c", client_id: CLIENT }, studio: false }), r);
  check("POST without X-Studio header is refused", r.statusCode === 403, r.body);

  calls = [];
  const f1 = fakeFetch((url, p) => p.get("grant_type") === "authorization_code"
    ? [200, { access_token: "AT1", expires_in: 3599, refresh_token: "RT-SECRET" }] : [400, {}]);
  r = res(); await h(req("POST", "exchange", { body: { code: "abc", client_id: CLIENT } }), r, f1);
  const cookie = String(r.headers["set-cookie"] || "");
  check("exchange returns access token", r.statusCode === 200 && JSON.parse(r.body).access_token === "AT1" && JSON.parse(r.body).kept === true, r.body);
  check("exchange uses postmessage redirect + secret", calls[0] && calls[0].body.includes("redirect_uri=postmessage") && calls[0].body.includes("client_secret=test-secret-not-real"));
  check("cookie is httpOnly, Secure, SameSite=Lax, path /api", /HttpOnly/.test(cookie) && /Secure/.test(cookie) && /SameSite=Lax/.test(cookie) && /Path=\/api/.test(cookie), cookie);
  check("refresh token is not readable in the cookie or the response", !cookie.includes("RT-SECRET") && !r.body.includes("RT-SECRET"));
  const jar = cookie.split(";")[0];

  calls = [];
  const f2 = fakeFetch((url, p) => p.get("grant_type") === "refresh_token" && p.get("refresh_token") === "RT-SECRET" ? [200, { access_token: "AT2", expires_in: 3599 }] : [400, { error: "invalid_grant" }]);
  r = res(); await h(req("GET", "token", { cookie: jar }), r, f2);
  check("token refresh with the cookie gives a new access token", r.statusCode === 200 && JSON.parse(r.body).access_token === "AT2", r.body);

  r = res(); await h(req("GET", "token", { cookie: "studio_rt=tampered" }), r, f2);
  check("tampered cookie -> 401", r.statusCode === 401, r.body);
  r = res(); await h(req("GET", "token"), r, f2);
  check("no cookie -> 401", r.statusCode === 401, r.body);

  const f3 = fakeFetch(() => [400, { error: "invalid_grant" }]);
  r = res(); await h(req("GET", "token", { cookie: jar }), r, f3);
  check("revoked refresh token clears the cookie", r.statusCode === 401 && /Max-Age=0/.test(String(r.headers["set-cookie"])), r.headers["set-cookie"]);

  // a later sign-in without a new refresh token keeps the earlier one
  const f4 = fakeFetch(() => [200, { access_token: "AT3", expires_in: 3599 }]);
  r = res(); await h(req("POST", "exchange", { cookie: jar, body: { code: "again", client_id: CLIENT } }), r, f4);
  check("re-sign-in keeps the stored refresh token", r.statusCode === 200 && JSON.parse(r.body).kept === true && /studio_rt=/.test(String(r.headers["set-cookie"])), r.body);

  r = res(); await h(req("POST", "exchange", { body: { code: "x", client_id: "evil" } }), r, f1);
  check("bad client id rejected", r.statusCode === 400, r.body);

  calls = [];
  r = res(); await h(req("POST", "signout", { cookie: jar }), r, fakeFetch(() => [200, {}]));
  check("sign-out revokes at Google and clears the cookie", r.statusCode === 200 && calls.some((c) => c.url.includes("/revoke")) && /Max-Age=0/.test(String(r.headers["set-cookie"])));

  const failed = results.filter((x) => !x.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed }));
  process.exit(failed.length ? 1 : 0);
})();
