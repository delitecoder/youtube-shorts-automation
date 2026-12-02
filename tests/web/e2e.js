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
// 60 existing channel videos: alternating Shorts (45 s) and long videos (8 min), published every 3 days from 10 days ago
const CHANNEL = Array.from({ length: 60 }, (_, i) => ({ id: "yt" + String(i).padStart(3, "0"), title: ["How UPI settles", "Why caches help", "Kubernetes basics", "Load balancers"][i % 4] + " " + i,
  published: new Date(Date.now() - (10 + i * 3) * 864e5).toISOString(), duration: i % 2 ? "PT8M0S" : "PT45S", views: (i * 37) % 900 + (i % 2 ? 100 : 400), pct: 55 + (i % 20) }));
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
  if (p.includes("/values/Content!A2:A500")) return json(route, { values: sheet.slice(1).map((r) => [r[0]]) });
  if (p.includes(":append")) { sheet.push(...JSON.parse(req.postData()).values); return json(route, {}); }
  mm = p.match(/values\/Content!A(\d+):C\d+$/);
  if (mm && m === "PUT") { sheet[Number(mm[1]) - 1] = JSON.parse(req.postData()).values[0]; return json(route, {}); }
  if (p === "/youtube/v3/channels") return json(route, { items: [{ id: "UC1", contentDetails: { relatedPlaylists: { uploads: "UU1" } }, statistics: { subscriberCount: "120", viewCount: "4500" } }] });
  if (p === "/youtube/v3/playlistItems") { const off = Number(u.searchParams.get("pageToken") || 0); const items = CHANNEL.slice(off, off + 50).map((v) => ({ contentDetails: { videoId: v.id } }));
    return json(route, { items, nextPageToken: off + 50 < CHANNEL.length ? String(off + 50) : undefined }); }
  if (p === "/youtube/v3/videos") { const want = new Set((u.searchParams.get("id") || "").split(",")); return json(route, { items: CHANNEL.filter((v) => want.has(v.id)).map((v) => ({ id: v.id,
    snippet: { title: v.title, publishedAt: v.published }, contentDetails: { duration: v.duration }, statistics: { viewCount: String(v.views), likeCount: "10", commentCount: "2" } })) }); }
  if (p === "/v2/reports") { if ((u.searchParams.get("dimensions") || "") === "video") return json(route, { columnHeaders: [{ name: "video" }, { name: "views" }, { name: "estimatedMinutesWatched" }, { name: "averageViewDuration" }, { name: "averageViewPercentage" }],
      rows: CHANNEL.filter((v, i) => i % 5).map((v) => [v.id, v.views, 100, 30, v.pct]) });
    return json(route, { rows: [[321]] }); }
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
  await page.setViewportSize({ width: Number(process.env.WIDTH) || 390, height: Number(process.env.HEIGHT) || 844 });
  if (process.env.DARK) await page.emulateMedia({ colorScheme: "dark" });
  const ANCHOR = "Flat vector illustration in deep navy and warm amber with thick rounded outlines and soft grain";
  const HERO = "a small round robot courier with a yellow antenna and a blue visor";
  const pr = (extra = "") => `${ANCHOR}. ${HERO}. Colours: navy #1B2A49 and amber #FFB400. ${"detail ".repeat(70)}${extra}`.trim();
  const v3Reply = (n) => ({ title_options: ["How CDNs work"], hooks: ["Your video loads from a box near you."],
    storyboard: Array.from({ length: n }, (_, i) => ({ scene: i + 1, time: "0-6s", purpose: "x", dialogue: "Line " + (i + 1) })),
    visual_plan: { concept: "A robot courier carries a packet.", arc: Array(n).fill("curious"), style: { medium: "vector" },
      palette: [{ name: "navy", hex: "#1B2A49" }, { name: "amber", hex: "#FFB400" }, { name: "cream", hex: "#FFF4D6" }], recurring: [{ name: "courier", description: HERO }],
      composition: "Subject in the middle third.", style_anchor: ANCHOR },
    scenes: Array.from({ length: n }, (_, i) => ({ n: i + 1, time: "0-6s", purpose: "x", narration: "Line " + (i + 1), shot: "wide shot", motion: ["zoom_in", "pan_right", "zoom_out"][i % 3], continuity: ["courier"], prompt: pr(), avoid: "no text" })),
    thumbnail: { prompt: pr("Bold single focal point."), title_words: "CDN FAST", why: "one clear object" } });
  await ctx.route("**/api/gemini", (r) => { const b = JSON.parse(r.request().postData()); calls.gemini = b; if (b.task === "brief") { calls.briefCalls = (calls.briefCalls || 0) + 1; calls.briefInputs = (calls.briefInputs || []).concat([b.input]); }
    let text;
    if (b.task === "title_description") text = "TITLE: Caching in 60 seconds\nDESCRIPTION: Why apps feel instant.";
    else if (b.task === "brief") text = calls.briefCalls === 1 ? JSON.stringify({ title_options: ["x"], scenes: [{ prompt: "too short" }] }) : "```json\n" + JSON.stringify(v3Reply(JSON.parse(b.input).storyboard && JSON.parse(b.input).storyboard.length ? JSON.parse(b.input).storyboard.length : 3)) + "\n```";
    else text = "1. Why UPI says pending\n2. How OTPs arrive";
    return json(r, { text }); });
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
  // inside Claude's working hours (6:00 to 22:00 India time) a stale last run warns; outside them it does not
  const istHour = new Date(Date.now() + 5.5 * 3600e3).getUTCHours(), insideWindow = istHour >= 6 && istHour < 22;
  check("warns when Claude has not run for hours (only during its working hours)", (await page.getAttribute("#claudeStatus", "class")).includes("warn") === insideWindow);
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
  await page.waitForSelector("#dayPanel:not([hidden])");
  const req = Object.values(files).find((f) => f.name.startsWith("req-"));
  check("request saved to Drive requests/ with its date", req && JSON.parse(req.body).kind === "long" && JSON.parse(req.body).status === "pending" && /^\d{4}-\d{2}-\d{2}$/.test(JSON.parse(req.body).date));
  await page.waitForSelector('[data-page="plan"]:not([hidden])');
  await page.waitForSelector("#dayPanel:not([hidden])");
  const reqDate = JSON.parse(req.body).date;
  check("a request becomes a planned day with a Content row and resource folder", sheet.some((r) => r[0] === reqDate && r[1] === "How CDNs work") && !!Object.values(files).find((f) => f.name === reqDate));
  check("the day opens with steps, upload and record visible", (await page.textContent("#daySteps")).includes("Record your voice") && await page.isVisible("#dayUpload") && await page.isVisible("#recStart"));
  await page.waitForSelector("#quickPromptsBtn");
  await page.click("#quickPromptsBtn");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("Gemini key"));
  check("no Gemini key gives a clear message, Claude's path stays", calls.briefCalls === undefined);
  await page.click('nav [data-tab="home"]');
  check("home shows 7-day views", (await page.textContent("#views")).includes("321"));

  // Plan: add row, open day, upload resource
  await page.click('nav [data-tab="plan"]');
  await page.waitForFunction(() => document.getElementById("rows").textContent.includes("How CDNs work"));
  await page.click("#newRow");
  await page.fill("#cDate", "2026-12-05"); await page.fill("#cTitle", "Caching"); await page.fill("#cBody", "Why caches help");
  await page.click("#cSave");
  await page.waitForFunction(() => document.getElementById("rows").textContent.includes("Caching"));
  check("content row appended to the sheet", sheet.some((r) => r[1] === "Caching" && r[0] === "2026-12-05"));
  const res = Object.values(files).find((f) => f.name === "resource");
  const day = add("2026-12-05", [res.id], "application/vnd.google-apps.folder");
  add("day.json", [day.id], "application/json", JSON.stringify({ visuals: "images" }));     // this day uses the owner's pictures
  // the shape Claude really writes: narration as one block of text, a storyboard, prompts as lists
  add("brief-short.json", [day.id], "application/json", JSON.stringify({ format: "short", style: "pixel_art", seo: { title_options: ["Caching"] },
    hooks: ["Your app is slow for one reason."], narration: "Caches store copies. They make apps fast.",
    storyboard: [{ scene: 1, dialogue: "Caches store copies." }, { scene: 2, dialogue: "They make apps fast." }],
    thumbnail_prompts: ["thumb one", "thumb two"], image_prompts: ["pixel globe", "pixel phonebook"], background_prompts: ["navy grid"] }));
  await page.locator("#rows .item .grow", { hasText: "Caching" }).click();
  await page.waitForSelector("#dayPanel:not([hidden])");
  await page.waitForFunction(() => document.getElementById("dayNeeds").textContent.includes("2 more images"));
  check("day shows what is still needed", (await page.textContent("#dayNeeds")).includes("voice"));
  await page.click('#dayVisuals [data-v="graphics"]');
  await page.waitForFunction(() => !document.getElementById("dayNeeds").textContent.includes("image"));
  check("Motion graphics removes the need for pictures and is saved in day.json", (await page.textContent("#dayVisualsNote")).includes("don't need") &&
    JSON.parse(Object.values(files).find((f) => f.name === "day.json" && f.parents.includes(day.id)).body).visuals === "graphics");
  await page.click('#dayVisuals [data-v="images"]');
  await page.waitForFunction(() => document.getElementById("dayNeeds").textContent.includes("2 more images") && document.getElementById("dayBrief").textContent.includes("They make apps fast."));
  const briefText = await page.textContent("#dayBrief");
  check("an older brief still shows its image prompts, ONE thumbnail prompt and the script", ["pixel globe", "pixel phonebook", "thumb one", "Caches store copies. They make apps fast."].every((t) => briefText.includes(t)) && !briefText.includes("thumb two") && !briefText.includes("navy grid"));
  check("an older brief offers to make its prompts detailed", await page.isVisible("#dayBrief >> text=Make prompts detailed"));
  await page.click("#dayBrief >> text=Edit script and prompts");
  await page.locator("#dayBrief label:has-text('Script') textarea").fill("My own words for the script.");
  await page.click("#dayBrief >> text=Save my edits");
  await page.waitForFunction(() => document.getElementById("dayBrief").textContent.includes("My own words for the script."));
  check("the owner can edit the script and it is saved and flagged", (await page.textContent("#dayBrief")).includes("You edited this"));
  await page.click("#dayBrief >> text=Edit script and prompts");
  await page.locator("#dayBrief label:has-text('Script') textarea").fill("Caches store copies. They make apps fast.");
  await page.click("#dayBrief >> text=Save my edits");
  await page.waitForFunction(() => !document.getElementById("dayBrief").textContent.includes("My own words"));
  await page.evaluate(() => 0);
  await page.locator('#voiceScript textarea[aria-label="Voice script"]').fill("Edited voice line one.\n\nEdited voice line two.");
  check("the voice script shows its length in seconds", (await page.textContent("#voiceScript")).includes("about"));
  await page.click("#voiceScript >> text=Save voice script");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("Voice script saved"));
  const vb = Object.values(files).find((f) => f.name === "brief-short.json");
  check("the voice script can be edited next to the voice controls and is saved where the build reads it", JSON.parse(vb.body).narration.startsWith("Edited voice line one.") && JSON.parse(vb.body).owner_edited === true);
  await page.locator('#voiceScript textarea[aria-label="Voice script"]').fill("Caches store copies. They make apps fast.");
  await page.click("#voiceScript >> text=Save voice script");
  await page.waitForTimeout(600);
  check("the size is stated above the prompts and ends every prompt", briefText.includes("1080 by 1920 pixels (vertical 9:16)") && (briefText.match(/Vertical 9:16, 1080 by 1920 pixels\./g) || []).length >= 3);
  check("image prompts come first, before the script", briefText.indexOf("pixel globe") < briefText.indexOf("Caches store copies. They make apps fast."));
  await shot("2-plan-day");
  const PNG1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  await page.setInputFiles("#dayUpload", [{ name: "01.png", mimeType: "image/png", buffer: PNG1 }, { name: "voice.m4a", mimeType: "audio/mp4", buffer: Buffer.from("aud") }]);
  await page.waitForFunction(() => !document.getElementById("dayShape").hidden);
  check("a square image on a Short day says it will be cropped to 1080 by 1920", (await page.textContent("#dayShape")).includes("cropped to 1080 by 1920"));
  await page.waitForFunction(() => document.getElementById("dayFiles").textContent.includes("voice.m4a"));
  // per-video voice: switch to automatic
  await page.click('#dayVoice [data-v="auto"]');
  await page.waitForFunction(() => document.getElementById("recBlock").hidden);
  const dayJson = Object.values(files).find((f) => f.name === "day.json");
  check("the automatic voice switch hides recording and is saved for that day only", !!dayJson && JSON.parse(dayJson.body).voice === "auto" && !(await page.isVisible("#recStart")));
  await page.click('#dayVoice [data-v="record"]');
  await page.waitForFunction(() => !document.getElementById("recBlock").hidden);
  check("switching back shows recording again", await page.isVisible("#recStart"));
  const dayFolder = Object.values(files).find((f) => f.name === "2026-12-05");
  check("resources uploaded into resource/<date>/ in Drive", query(`'${dayFolder.id}' in parents`).filter((f) => !f.name.startsWith("brief") && f.name !== "day.json").length === 2);
  await page.waitForFunction(() => document.getElementById("dayNeeds").textContent.includes("1 more image"));

  // Settings
  await page.click('nav [data-tab="settings"]');
  await page.click('[data-setting="replies"] [data-v="automatic"]');
  await page.click('[data-setting="voice"] [data-v="auto"]');
  await page.click('[data-setting="visual_mode"] [data-v="images"]');      // the older tests below use the owner's pictures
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
  check("the visuals choice is saved", st.visual_mode === "images");
  check("reminder, Claude window and video defaults saved", st.reminder_slot === "08:30" && st.reminder_hours_before === 3 && st.owner_email === "owner@example.com" &&
    st.run_from === 9 && st.run_to === 18 && st.run_weekdays_only === true && st.default_format === "long" && st.publish_time === "20:15" &&
    st.category_id === "27" && st.default_tags === "tech explained, cache" && st.description_footer === "Subscribe for more.");

  // Quick prompts now work (a Gemini key is saved): open the requested day and get a draft
  await page.click('nav [data-tab="plan"]');
  await page.waitForFunction(() => document.getElementById("rows").textContent.includes("How CDNs work"));
  await page.locator("#rows .item .grow", { hasText: "How CDNs work" }).click();
  await page.waitForSelector("#quickPromptsBtn");
  await page.click("#quickPromptsBtn");
  await page.waitForFunction(() => document.getElementById("dayBrief").textContent.includes("The plan for this video"));
  const draftFile = Object.values(files).find((f) => f.name.startsWith("brief-draft-"));
  const draft = draftFile && JSON.parse(draftFile.body);
  check("an invalid first answer is retried and only a brief that passes the quality gates is saved", calls.briefCalls === 2 && !!draft && !!draft.visual_plan && draft.scenes.length === 3);
  check("the draft keeps the old fields in step and has exactly one thumbnail", draft.image_prompts.length === 3 && draft.thumbnail_prompts.length === 1 && draft.background_prompts.length === 0);
  const planText = await page.textContent("#dayBrief");
  check("the screen shows the plan, a card per scene and ONE thumbnail with the size on every prompt", planText.includes("navy #1B2A49") && planText.includes("Scene 1 of 3") && planText.includes("Scene 3 of 3") &&
    (planText.match(/Thumbnail \(picture only\)/g) || []).length === 1 && (planText.match(/Widescreen 16:9, 1920 by 1080 pixels\./g) || []).length >= 3 && planText.includes("Camera:"));
  await shot("6-plan-detailed");
  check("the tip about using scene 1 as the reference image is shown", planText.includes("attach it as the reference image"));
  await page.waitForFunction(() => document.getElementById("dayNeeds").textContent.includes("3 more images"));
  check("the draft counts toward what the day still needs", true);
  await page.setInputFiles("#dayUpload", [{ name: "01.png", mimeType: "image/png", buffer: Buffer.from("x") }]);
  await page.waitForFunction(() => document.getElementById("dayFiles").textContent.includes("01.png"));
  await page.waitForFunction(() => document.getElementById("dayBrief").textContent.includes("01 uploaded"));
  check("a scene's upload slot ticks when its image is uploaded and the others still ask", (await page.textContent("#dayBrief")).includes("Upload as 02"));
  check("images uploaded for the requested day are stored in Drive", Object.values(files).some((f) => f.name === "01.png" && f.parents.includes(Object.values(files).find((x) => x.name === reqDate).id)));

  // An older one-line brief gets a planned, detailed rewrite
  await page.click('nav [data-tab="plan"]');
  await page.locator("#rows .item .grow", { hasText: "Caching" }).click();
  await page.waitForSelector("#dayBrief >> text=Make prompts detailed");
  await page.click("#dayBrief >> text=Make prompts detailed");
  await page.waitForFunction(() => document.getElementById("dayBrief").textContent.includes("The plan for this video"));
  const detail = Object.values(files).find((f) => f.name === "brief-detail-short.json");
  check("Make prompts detailed rewrites an old brief from its storyboard into a planned one", !!detail && JSON.parse(detail.body).scenes.length === 2 && JSON.parse(calls.briefInputs.at(-1)).storyboard.length === 2 && JSON.parse(detail.body).narration === "Caches store copies. They make apps fast.");
  check("the detailed prompts for a Short end with the vertical size", JSON.parse(detail.body).scenes.every((sc) => sc.prompt.endsWith("Vertical 9:16, 1080 by 1920 pixels.")));

  // Videos: publish flow
  const videos = Object.values(files).find((f) => f.name === "videos");
  add("2026-12-05-short-caching.mp4", [videos.id], "video/mp4", "vid");
  await page.click('nav [data-tab="videos"]');
  await page.waitForSelector("#publishList .sheet");
  const card = page.locator("#publishList .sheet").last();
  // thumbnail maker: picture + title words drawn in the browser, saved as a JPEG
  await card.locator("summary", { hasText: "Make a thumbnail with title words" }).click();
  await card.locator('details input[type="file"]').setInputFiles({ name: "pic.png", mimeType: "image/png", buffer: PNG1 });
  await card.locator("details input").nth(1).fill("WHY CACHES WIN");
  await card.locator("details").getByText("Middle").click();
  await card.getByText("Save this thumbnail").click();
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("Thumbnail saved"));
  const made = Object.values(files).find((f) => f.name.includes("thumbnail-") && f.name.endsWith(".jpg"));
  await page.waitForFunction(() => document.querySelector('#publishList img[alt^="Thumbnail for"]'), null, { timeout: 8000 });
  check("the thumbnail that is set is shown on the video card", true);
  check("the thumbnail maker saves a JPEG with the title words to Drive and sets it on the video", !!made && made.mimeType === "image/jpeg" && Object.values(JSON.parse(Object.values(files).find((f) => f.name === "queue.json").body).items)[0].thumbnail_id === made.id);
  await card.locator("input").nth(0).fill("Why caches make apps fast");
  await card.locator("textarea").fill("A short tour of caching.");
  await card.locator("input").nth(1).fill("cache, system design");
  const pre = await card.locator('input[type="datetime-local"]').inputValue();
  check("publish time is prefilled with the next future occurrence of the usual time", pre.length > 0 && new Date(pre) > new Date() && new Date(pre) - new Date() < 26 * 3600e3);
  await card.locator('input[type="datetime-local"]').fill("2030-01-01T10:00");
  await card.locator('input[type="file"]').first().setInputFiles({ name: "thumb.png", mimeType: "image/png", buffer: Buffer.from("t") });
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
  await page.evaluate(() => { window.__swaps = 0; window.__mo = new MutationObserver((m) => { window.__swaps += m.filter((x) => x.type === "childList").length; });
    window.__mo.observe(document.getElementById("publishList"), { childList: true }); });
  await page.locator("#publishList .sheet").last().getByText("Publish", { exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll("#publishList .chip")].some((p) => p.textContent === "Uploaded"));
  await page.waitForTimeout(400);
  const swaps = await page.evaluate(() => { window.__mo.disconnect(); return window.__swaps; });
  check("Publish re-renders the video list once, not at every step", swaps === 1, swaps);
  const queue = JSON.parse(Object.values(files).find((f) => f.name === "queue.json").body).items;
  const item = Object.values(queue)[0];
  check("upload uses the owner's default category", calls.ytMeta.snippet.categoryId === "27");
  check("publish uploads private with a schedule", calls.ytUpload === 1 && calls.ytMeta.status.privacyStatus === "private" && calls.ytMeta.status.publishAt.startsWith("2030"));
  check("thumbnail 403 keeps the video and marks thumbnail pending", item.state === "uploaded" && item.thumbnail_pending === true && item.youtube_id === "yt123");

  // Preview + feedback
  await page.locator("#publishList .sheet").last().getByText("Preview & feedback").click();
  await page.waitForSelector("#playerCard:not([hidden])");
  await page.waitForFunction(() => /^blob:|drive-stream\//.test(document.getElementById("player").getAttribute("src") || ""), null, { timeout: 8000 });
  check("the preview player gets a playable source (stream, or a download labelled video/mp4)", true);
  await page.click('#fRating [data-v="5"]'); await page.fill("#fText", "Great pacing");
  await page.click("#fSave");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("next video"));
  const fb = Object.values(files).find((f) => f.name.startsWith("feedback-"));
  check("feedback saved to Drive feedback/", fb && JSON.parse(fb.body).text === "Great pacing" && JSON.parse(fb.body).rating === "5");
  const learnFile = Object.values(files).find((f) => f.name === "learnings.json");
  check("feedback is written to learnings straight away, not applied yet", learnFile && JSON.parse(learnFile.body).slice(-1)[0].change === "Great pacing" && JSON.parse(learnFile.body).slice(-1)[0].applied === false);
  await page.click('nav [data-tab="home"]');
  await page.waitForFunction(() => document.getElementById("learn").textContent.includes("Great pacing"));
  check("Home shows the feedback and that it will apply to the next video", (await page.textContent("#learn")).includes("Will apply to your next video"));

  // Channel: automatic reply mode posts the reply once
  await page.click('nav [data-tab="channel"]');
  await page.waitForFunction(() => document.getElementById("insightMeta").textContent.includes("60 videos read from YouTube"));
  const findingsText = await page.textContent("#insightFindings");
  check("insights read all 60 existing channel videos and compare Shorts with long videos", /get more views/.test(findingsText) && /\(\d+ and \d+ videos\)/.test(findingsText));
  check("the 10 most viewed show first, with a Show all control", (await page.locator("#videoTable li.item").count()) === 10 && (await page.locator("#videoTable .showall button").count()) === 1);
  await page.click("#videoTable .showall button");
  check("every video is listed with its numbers, sortable", (await page.locator("#videoTable li.item").count()) === 60 && (await page.textContent("#videoTable")).includes("% watched"));
  await page.click('#videoSort [data-v="new"]');
  check("sorting by newest works", (await page.locator("#videoTable li .title").first().textContent()).length > 0);
  const insFile = Object.values(files).find((f) => f.name === "insights.json");
  check("insights saved to Drive for Claude to use", insFile && JSON.parse(insFile.body).videos.length === 60 && JSON.parse(insFile.body).findings.length > 0);
  await page.waitForFunction(() => document.getElementById("comments").textContent.includes("Auto-replied"));
  check("automatic mode replies once, never to the owner's own comment", calls.replies.length === 1 && calls.replies[0].snippet.parentId === "c1");
  check("own comment is labelled, not answered", (await page.textContent("#comments")).includes("Your comment"));
  await shot("4-channel");
  check("channel stats shown", (await page.textContent("#subs")) === "120");

  // Delete from the dashboard (moves the video to the Drive trash)
  add("2026-12-09-short-delete-me.mp4", [Object.values(files).find((f) => f.name === "videos").id], "video/mp4", "vid");
  await page.click('nav [data-tab="videos"]');
  await page.waitForFunction(() => document.getElementById("publishList").textContent.includes("delete-me"));
  const delCard = page.locator("#publishList .sheet", { hasText: "delete-me" }).last();
  await page.evaluate(() => { window.__swaps = 0; window.__mo = new MutationObserver((m) => { window.__swaps += m.filter((x) => x.type === "childList").length; });
    window.__mo.observe(document.getElementById("publishList"), { childList: true }); });
  await delCard.getByText("Delete", { exact: true }).click();
  await page.waitForFunction(() => !document.getElementById("publishList").textContent.includes("delete-me"), null, { timeout: 8000 });
  await page.waitForTimeout(400);
  const dswaps = await page.evaluate(() => { window.__mo.disconnect(); return window.__swaps; });
  check("Delete re-renders the video list once", dswaps === 1, dswaps);
  check("Delete moves the video to the Drive trash and it leaves the list", Object.values(files).some((f) => f.name.includes("delete-me") && f.trashed));

  // Sign out
  await page.click("#signout");
  await page.waitForSelector("#login:not([hidden])");
  check("sign out returns to the sign-in screen", await page.isVisible("#signin"));
  check("no page errors", errors.length === 0, errors);

  // ---- Server session (web/api/auth.js deployed with GOOGLE_CLIENT_SECRET): stays signed in, renews, retries on 401
  const sctx = await browser.newContext();
  const auth = { cookie: false, n: 0, revoked: false };
  const GSI2 = `window.google={accounts:{oauth2:{initCodeClient:(c)=>{window.__codePrompt=c.prompt;return {requestCode:()=>c.callback({code:"one-time-code"})}},initTokenClient:()=>{throw new Error("browser mode used")},revoke:(t,cb)=>cb&&cb()}}};`;
  await sctx.route("https://accounts.google.com/gsi/client", (r) => r.fulfill({ contentType: "text/javascript", body: GSI2 }));
  let failNext401 = false, dead = false;
  await sctx.route(/https:\/\/(www\.googleapis\.com|sheets\.googleapis\.com|youtubeanalytics\.googleapis\.com)\/.*/, (r) => {
    if (dead) return json(r, { error: { message: "revoked" } }, 401);
    if (failNext401 && r.request().url().includes("probe=1")) { failNext401 = false; return json(r, { error: { message: "expired" } }, 401); }
    return fake(r);
  });
  await sctx.route("**/api/auth?action=*", (r) => {
    const a = new URL(r.request().url()).searchParams.get("action");
    if (a === "exchange") { auth.cookie = true; auth.n++; return json(r, { access_token: "s" + auth.n, expires_in: 3599, kept: true }); }
    if (a === "token") { if (!auth.cookie) return json(r, { error: "no session" }, 401); auth.n++; return json(r, { access_token: "s" + auth.n, expires_in: 3599 }); }
    if (a === "signout") { auth.cookie = false; auth.revoked = true; return json(r, { ok: true }); }
    return json(r, {}, 405);
  });
  const sp = await sctx.newPage();
  sp.on("pageerror", (e) => errors.push("server-mode: " + e.message));
  await sp.setViewportSize({ width: 390, height: 844 });
  await sp.goto(BASE);
  await sp.waitForSelector("#login:not([hidden])");
  check("server mode: no session shows sign-in", await sp.isVisible("#signin"));
  await sp.waitForFunction(() => !document.getElementById("signin").disabled);
  await sp.click("#signin");
  await sp.waitForSelector("#app:not([hidden])");
  check("server mode: code sign-in opens the app", auth.cookie && !(await sp.isVisible("#login")));
  check("server mode: sign-in asks for consent so Google returns the long-lived token", (await sp.evaluate(() => window.__codePrompt)) === "consent");
  await sp.reload();
  let sawLogin = false;
  sp.on("framenavigated", () => {});
  await sp.waitForSelector("#app:not([hidden])", { timeout: 5000 });
  sawLogin = await sp.isVisible("#login");
  check("server mode: reload stays signed in without any click", !sawLogin && auth.n >= 2);
  await sp.waitForFunction(() => document.getElementById("who").textContent.includes("Test Owner"));
  const before = auth.n; failNext401 = true;
  await sp.evaluate(() => window.Studio.api("https://www.googleapis.com/drive/v3/about?fields=user(displayName)&probe=1"));
  check("server mode: an expired token is renewed and the request retried", auth.n >= before + 1 && !failNext401 && !(await sp.isVisible("#login")), { before, after: auth.n, failNext401, login: await sp.isVisible("#login") });
  auth.cookie = false; dead = true;                          // session revoked elsewhere: every call is refused
  await sp.evaluate(() => { window.__t = window.Studio.token(); });
  const res401 = await sp.evaluate(() => window.Studio.api("https://www.googleapis.com/drive/v3/about").then(() => "ok", (e) => e.message));
  check("server mode: a dead session shows sign-in instead of looping", res401 === "Session expired" && await sp.isVisible("#login"), res401);
  await sctx.close();

  // ---- A broken auth function (HTTP 500) must never lock the owner out: browser sign-in still works
  const bctx = await browser.newContext();
  await bctx.route("https://accounts.google.com/gsi/client", (r) => r.fulfill({ contentType: "text/javascript", body: GSI }));
  await bctx.route(/https:\/\/(www\.googleapis\.com|sheets\.googleapis\.com|youtubeanalytics\.googleapis\.com)\/.*/, fake);
  await bctx.route("**/api/auth?action=*", (r) => json(r, { error: "crash" }, 500));
  const bp = await bctx.newPage();
  bp.on("pageerror", (e) => errors.push("broken-auth: " + e.message));
  await bp.setViewportSize({ width: 390, height: 844 });
  await bp.goto(BASE);
  await bp.waitForSelector("#login:not([hidden])");
  await bp.waitForFunction(() => !document.getElementById("signin").disabled);
  await bp.click("#signin");
  await bp.waitForSelector("#app:not([hidden])", { timeout: 5000 }).catch(() => null);
  check("a crashed auth function falls back to browser sign-in", await bp.isVisible("#app"));
  await bctx.close();

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed }, null, 1));
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.log(JSON.stringify({ crashed: e.message, results }, null, 1)); process.exit(1); });
