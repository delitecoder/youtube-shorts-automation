/* End-to-end check of the dashboard against an in-memory fake of Google Drive, Sheets and YouTube.
 * Usage: node tests/web/e2e.js <url-of-served-web-dir>   (prints JSON; exit 1 on failure) */
const { chromium } = require("playwright");
const BASE = process.argv[2];
const SHOTS = process.env.SHOTS || "";
const ROOT = "1DrkaYk2eLFrR87ERSIWMVzlVlwct-m2V";
let nextId = 1;
const files = { [ROOT]: { id: ROOT, name: "root", mimeType: "application/vnd.google-apps.folder", parents: [], body: "" } };
const sheet = [["date", "title", "content"], ["2030-01-02", "Why your UPI payment says pending", "Talk to the viewer"]];
files.status = { id: "status", name: "claude_status.json", parents: [ROOT], mimeType: "application/json",
  body: JSON.stringify({ last_run_at: "2020-01-01T08:00:00+05:30", outcome: "ok", note: "" }) };
files.sug = { id: "sug", name: "topic_suggestions.json", parents: [ROOT], mimeType: "application/json",
  body: JSON.stringify([{ topic: "Why UPI sometimes says pending", description: "Follow-up to your top video", kind: "short" },
                        { topic: "How Netflix streams to millions", description: "System design deep dive", kind: "long" }]) };
const calls = { replies: [], ytUpload: 0, thumb: 0 };
function add(name, parents, mimeType, body) { const id = "f" + nextId++; files[id] = { id, name, parents, mimeType, body: body || "", createdTime: new Date().toISOString() }; return files[id]; }
function query(q) {
  const parent = (q.match(/'([^']+)' in parents/) || [])[1];
  const name = (q.match(/name='((?:[^'\\]|\\.)*)'/) || [])[1];
  const mime = (q.match(/mimeType='([^']+)'/) || [])[1];
  const mimeHas = (q.match(/mimeType contains '([^']+)'/) || [])[1];
  return Object.values(files).filter((f) => !f.trashed && f.id !== ROOT && (!parent || f.parents.includes(parent)) && (!name || f.name === name.replace(/\\'/g, "'")) && (!mime || f.mimeType === mime) && (!mimeHas || f.mimeType.includes(mimeHas)));
}
function parseMultipart(buf, ctype) {
  const boundary = ctype.split("boundary=")[1];
  const parts = buf.toString("latin1").split("--" + boundary).slice(1, -1);
  const meta = JSON.parse(parts[0].split("\r\n\r\n").slice(1).join("\r\n\r\n").trim());
  const head = parts[1].split("\r\n\r\n")[0];
  const body = parts[1].slice(head.length + 4, -2);
  return { meta, body, mime: (head.match(/Content-Type: (.*)/i) || [])[1] || "" };
}
const json = (route, obj, status = 200, headers = {}) => route.fulfill({ status, contentType: "application/json", headers, body: JSON.stringify(obj) });

async function fake(route) {
  const req = route.request(); const u = new URL(req.url()); const m = req.method(); const p = u.pathname;
  if (p === "/drive/v3/about") return json(route, { user: { displayName: "Test Owner", emailAddress: "owner@example.com" } });
  if (p === "/drive/v3/files" && m === "GET") return json(route, { files: query(u.searchParams.get("q") || "") });
  if (p === "/drive/v3/files" && m === "POST") { const b = JSON.parse(req.postData()); return json(route, add(b.name, b.parents, b.mimeType)); }
  let mm = p.match(/^\/drive\/v3\/files\/([^/]+)$/);
  if (mm && m === "GET") return route.fulfill({ status: 200, body: files[mm[1]].body });
  if (mm && m === "PATCH") { Object.assign(files[mm[1]], JSON.parse(req.postData())); return json(route, files[mm[1]]); }
  mm = p.match(/^\/upload\/drive\/v3\/files\/([^/]+)$/);
  if (mm && m === "PATCH") { files[mm[1]].body = req.postData(); return json(route, files[mm[1]]); }
  if (p === "/upload/drive/v3/files" && m === "POST") { const mp = parseMultipart(req.postDataBuffer(), req.headers()["content-type"]); return json(route, add(mp.meta.name, mp.meta.parents, mp.mime || "application/octet-stream", mp.body)); }
  if (p.includes("/values/Content!A2:C500")) return json(route, { values: sheet.slice(1) });
  if (p.includes(":append")) { sheet.push(...JSON.parse(req.postData()).values); return json(route, {}); }
  mm = p.match(/values\/Content!A(\d+):C\d+$/);
  if (mm && m === "PUT") { sheet[Number(mm[1]) - 1] = JSON.parse(req.postData()).values[0]; return json(route, {}); }
  if (p === "/youtube/v3/channels") return json(route, { items: [{ id: "UC1", statistics: { subscriberCount: "120", viewCount: "4500" } }] });
  if (p === "/v2/reports") return json(route, { rows: [[321]] });
  if (p === "/youtube/v3/commentThreads") return json(route, { items: [
    { snippet: { totalReplyCount: 0, topLevelComment: { id: "c0", snippet: { authorDisplayName: "Me", authorChannelId: { value: "UC1" }, textDisplay: "Pinned: tell me your questions" } } } },
    { snippet: { totalReplyCount: 0, topLevelComment: { id: "c1", snippet: { authorDisplayName: "Asha", authorChannelId: { value: "UCx" }, textDisplay: "How does this work?" } } } }] });
  if (p === "/youtube/v3/comments" && m === "POST") { calls.replies.push(JSON.parse(req.postData())); return json(route, { id: "r1" }); }
  if (p === "/upload/youtube/v3/videos" && m === "POST") { calls.ytUpload++; calls.ytMeta = JSON.parse(req.postData()); return json(route, {}, 200, { Location: "https://www.googleapis.com/upload/youtube/v3/session/1", "Access-Control-Expose-Headers": "Location" }); }
  if (p === "/upload/youtube/v3/session/1") return json(route, { id: "yt123" });
  if (p === "/upload/youtube/v3/thumbnails/set") { calls.thumb++; return json(route, { error: { message: "needs verification" } }, 403); }
  return json(route, { error: { message: "unhandled " + m + " " + p } }, 500);
}

const GSI = `window.google={accounts:{oauth2:{initTokenClient:(c)=>({requestAccessToken:()=>c.callback({access_token:"tok",expires_in:3600})}),revoke:(t,cb)=>cb&&cb()}}};`;
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail });

(async () => {
  const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] });
  const ctx = await browser.newContext();
  await ctx.route("https://accounts.google.com/gsi/client", (r) => r.fulfill({ contentType: "text/javascript", body: GSI }));
  await ctx.route(/https:\/\/(www\.googleapis\.com|sheets\.googleapis\.com|youtubeanalytics\.googleapis\.com)\/.*/, fake);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.accept());
  await page.setViewportSize({ width: 390, height: 844 });
  if (process.env.DARK) await page.emulateMedia({ colorScheme: "dark" });
  await ctx.route("**/api/gemini", (r) => { const b = JSON.parse(r.request().postData()); calls.gemini = b;
    return json(r, { text: b.task === "title_description" ? "TITLE: Caching in 60 seconds\nDESCRIPTION: Why apps feel instant." : "1. Why UPI says pending\n2. How OTPs arrive" }); });
  const shot = async (name) => { if (SHOTS) { await page.waitForTimeout(250); await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: !!process.env.FULL }); } };
  const toast = async () => (await page.textContent("#toast")) || "";

  await page.goto(BASE);
  await page.waitForFunction(() => !document.getElementById("signin").disabled);
  await shot("0-sign-in");
  check("sign-in screen shown first", await page.isVisible("#login") && !(await page.isVisible("#app")));
  await page.click("#signin");
  await page.waitForSelector("#app:not([hidden])");
  check("after sign-in the sign-in screen is gone", !(await page.isVisible("#login")) && !(await page.isVisible("#signin")));
  await page.waitForFunction(() => document.getElementById("who").textContent.includes("Test Owner"));
  check("header shows the signed-in name", true);

  await page.reload();
  await page.waitForSelector("#app:not([hidden])", { timeout: 5000 });
  check("still signed in after reload", !(await page.isVisible("#login")));
  await page.waitForFunction(() => document.getElementById("pipeline").textContent.includes("UPI payment"));
  check("production track lists upcoming days", (await page.locator("#pipeline .track").count()) >= 1);
  await page.waitForSelector("#claudeStatus:not([hidden])");
  check("warns when Claude has not run for hours", (await page.getAttribute("#claudeStatus", "class")).includes("warn"));
  await shot("1-home");

  // Home: on-demand request
  await page.waitForFunction(() => document.getElementById("reqSuggest").options.length === 3);
  await page.selectOption("#reqSuggest", "1");
  check("suggestion fills topic, notes and kind", (await page.inputValue("#reqTopic")) === "How Netflix streams to millions" &&
    (await page.inputValue("#reqNotes")).includes("deep dive") && (await page.getAttribute('#reqKind [data-v="long"]', "aria-pressed")) === "true");
  await page.fill("#askInput", "Ideas for next week");
  await page.click('#askTask [data-v="topics"]');
  await page.click("#askSend");
  await page.waitForFunction(() => document.getElementById("askOut").textContent.length > 0);
  check("Ask Gemini shows the answer and sends the Drive folder for the key", (await page.textContent("#askOut")).includes("UPI") && calls.gemini.task === "topics" && calls.gemini.root === ROOT);
  await page.click('#reqKind [data-v="long"]');
  await page.fill("#reqTopic", "How CDNs work");
  await page.click("#reqSend");
  await page.waitForFunction(() => document.getElementById("reqList").textContent.includes("How CDNs work"));
  const req = Object.values(files).find((f) => f.name.startsWith("req-"));
  check("request saved to Drive requests/", req && JSON.parse(req.body).kind === "long" && JSON.parse(req.body).status === "pending");
  check("home shows 7-day views", (await page.textContent("#views")).includes("321"));

  // Plan: add row, open day, upload resource
  await page.click('nav [data-tab="plan"]');
  await page.click("#newRow");
  await page.fill("#cDate", "2026-12-05"); await page.fill("#cTitle", "Caching"); await page.fill("#cBody", "Why caches help");
  await page.click("#cSave");
  await page.waitForFunction(() => document.getElementById("rows").textContent.includes("Caching"));
  check("content row appended to the sheet", sheet.some((r) => r[1] === "Caching" && r[0] === "2026-12-05"));
  const res = Object.values(files).find((f) => f.name === "resource");
  const day = add("2026-12-05", [res.id], "application/vnd.google-apps.folder");
  add("brief-short.json", [day.id], "application/json", JSON.stringify({ format: "short", image_prompts: ["a", "b"], seo: { title_options: ["Caching"] } }));
  await page.click("#rows .item div");
  await page.waitForSelector("#dayPanel:not([hidden])");
  await page.waitForFunction(() => document.getElementById("dayNeeds").textContent.includes("2 more images"));
  check("day shows what is still needed", (await page.textContent("#dayNeeds")).includes("voice"));
  await shot("2-plan-day");
  await page.setInputFiles("#dayUpload", [{ name: "01.png", mimeType: "image/png", buffer: Buffer.from("png") }, { name: "voice.m4a", mimeType: "audio/mp4", buffer: Buffer.from("aud") }]);
  await page.waitForFunction(() => document.getElementById("dayFiles").textContent.includes("voice.m4a"));
  const dayFolder = Object.values(files).find((f) => f.name === "2026-12-05");
  check("resources uploaded into resource/<date>/ in Drive", query(`'${dayFolder.id}' in parents`).filter((f) => !f.name.startsWith("brief")).length === 2);
  await page.waitForFunction(() => document.getElementById("dayNeeds").textContent.includes("1 more image"));

  // Settings
  await page.click('nav [data-tab="settings"]');
  await page.click('[data-setting="replies"] [data-v="automatic"]');
  await page.click('[data-setting="voice"] [data-v="auto"]');
  await page.fill("#sSlot", "08:30"); await page.fill("#sHours", "3"); await page.fill("#sEmail", "owner@example.com");
  await page.selectOption("#sFrom", "9"); await page.selectOption("#sTo", "18");
  await page.click('[data-setting="run_weekdays_only"] [data-v="true"]');
  await page.click('[data-setting="default_format"] [data-v="long"]');
  await page.fill("#sPubTime", "20:15"); await page.selectOption("#sCategory", "27");
  await page.fill("#sTags", "tech explained, cache"); await page.fill("#sFooter", "Subscribe for more.");
  await page.fill("#sHours", "0"); await page.click("#sSave");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("1 to 24"));
  check("invalid reminder hours are refused before saving", true);
  await page.fill("#sHours", "3");
  await page.selectOption("#sFrom", "20");
  await page.click("#sSave");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("earlier"));
  check("an end hour before the start hour is refused", true);
  await page.selectOption("#sFrom", "9");
  await page.fill("#gemKey", "AIzaSyFAKEKEYFORTESTING1234567890");
  await page.click("#gemSave");
  await page.waitForFunction(() => document.getElementById("gemStatus").textContent.includes("A key is saved"));
  const gk = Object.values(files).find((f) => f.name === "gemini_key.json");
  check("Gemini key saved to the owner's Drive and not echoed back", gk && JSON.parse(gk.body).key.startsWith("AIza") && (await page.inputValue("#gemKey")) === "" && !(await page.content()).includes("FAKEKEYFORTESTING"));
  await shot("5-settings");
  await page.click("#sSave");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("Settings saved"));
  await page.fill("#rulesText", "Keep Shorts under 50 seconds.");
  await page.click("#rulesSave");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("Rules saved"));
  check("owner rules saved to Drive", (Object.values(files).find((f) => f.name === "owner_rules.md") || {}).body === "Keep Shorts under 50 seconds.");
  const st = JSON.parse(Object.values(files).find((f) => f.name === "settings.json").body);
  check("settings saved to Drive", st.replies === "automatic" && st.voice === "auto" && st.delete === "default");
  check("reminder, Claude window and video defaults saved", st.reminder_slot === "08:30" && st.reminder_hours_before === 3 && st.owner_email === "owner@example.com" &&
    st.run_from === 9 && st.run_to === 18 && st.run_weekdays_only === true && st.default_format === "long" && st.publish_time === "20:15" &&
    st.category_id === "27" && st.default_tags === "tech explained, cache" && st.description_footer === "Subscribe for more.");

  // Videos: publish flow
  const videos = Object.values(files).find((f) => f.name === "videos");
  add("2026-12-05-short-caching.mp4", [videos.id], "video/mp4", "vid");
  await page.click('nav [data-tab="videos"]');
  await page.waitForSelector("#publishList .sheet");
  const card = page.locator("#publishList .sheet").last();
  await card.locator("input").nth(0).fill("Why caches make apps fast");
  await card.locator("textarea").fill("A short tour of caching.");
  await card.locator("input").nth(1).fill("cache, system design");
  const pre = await card.locator('input[type="datetime-local"]').inputValue();
  check("publish time is prefilled with the next future occurrence of the usual time", pre.length > 0 && new Date(pre) > new Date() && new Date(pre) - new Date() < 26 * 3600e3);
  await card.locator('input[type="datetime-local"]').fill("2030-01-01T10:00");
  await card.locator('input[type="file"]').setInputFiles({ name: "thumb.png", mimeType: "image/png", buffer: Buffer.from("t") });
  await card.getByText("Suggest with Gemini").click();
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("Filled in"));
  check("Gemini fills title and description", (await card.locator("input").nth(0).inputValue()) === "Caching in 60 seconds");
  await card.locator("input").nth(0).fill("Why caches make apps fast");
  await shot("3-videos");
  await card.getByText("Save", { exact: true }).click();
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("Saved"));
  await page.locator("#publishList .sheet").last().getByText("Mark ready").click();
  await page.waitForFunction(() => [...document.querySelectorAll("#publishList .chip")].some((p) => p.textContent === "Ready"));
  check("nothing uploaded before Publish", calls.ytUpload === 0);
  await page.locator("#publishList .sheet").last().getByText("Publish", { exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll("#publishList .chip")].some((p) => p.textContent === "Uploaded"));
  const queue = JSON.parse(Object.values(files).find((f) => f.name === "queue.json").body).items;
  const item = Object.values(queue)[0];
  check("upload uses the owner's default category", calls.ytMeta.snippet.categoryId === "27");
  check("publish uploads private with a schedule", calls.ytUpload === 1 && calls.ytMeta.status.privacyStatus === "private" && calls.ytMeta.status.publishAt.startsWith("2030"));
  check("thumbnail 403 keeps the video and marks thumbnail pending", item.state === "uploaded" && item.thumbnail_pending === true && item.youtube_id === "yt123");

  // Preview + feedback
  await page.locator("#publishList .sheet").last().getByText("Preview & feedback").click();
  await page.waitForSelector("#playerCard:not([hidden])");
  await page.click('#fRating [data-v="5"]'); await page.fill("#fText", "Great pacing");
  await page.click("#fSave");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("next video"));
  const fb = Object.values(files).find((f) => f.name.startsWith("feedback-"));
  check("feedback saved to Drive feedback/", fb && JSON.parse(fb.body).text === "Great pacing" && JSON.parse(fb.body).rating === "5");

  // Channel: automatic reply mode posts the reply once
  await page.click('nav [data-tab="channel"]');
  await page.waitForFunction(() => document.getElementById("comments").textContent.includes("Auto-replied"));
  check("automatic mode replies once, never to the owner's own comment", calls.replies.length === 1 && calls.replies[0].snippet.parentId === "c1");
  check("own comment is labelled, not answered", (await page.textContent("#comments")).includes("Your comment"));
  await shot("4-channel");
  check("channel stats shown", (await page.textContent("#subs")) === "120");

  // Sign out
  await page.click("#signout");
  await page.waitForSelector("#login:not([hidden])");
  check("sign out returns to the sign-in screen", await page.isVisible("#signin"));
  check("no page errors", errors.length === 0, errors);

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed }, null, 1));
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.log(JSON.stringify({ crashed: e.message, results }, null, 1)); process.exit(1); });
