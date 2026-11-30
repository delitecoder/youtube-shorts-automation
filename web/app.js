/* Studio dashboard. Runs entirely in the browser: Google sign-in, Drive, Sheets, YouTube read APIs.
   No server, no paid service. All user-visible text is set with textContent (no HTML injection). */
(function () {
  "use strict";
  const C = window.STUDIO_CONFIG || {};
  const $ = (id) => document.getElementById(id);
  const DRIVE = "https://www.googleapis.com/drive/v3";
  const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
  const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
  const YT = "https://www.googleapis.com/youtube/v3";
  const ANALYTICS = "https://youtubeanalytics.googleapis.com/v2/reports";

  let token = null, tokenClient = null, folders = {}, settings = {};

  function msg(text) {
    const m = $("msg"); m.textContent = text; m.style.display = "block";
    clearTimeout(msg.t); msg.t = setTimeout(() => (m.style.display = "none"), 3200);
  }
  function el(tag, text, cls) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  function fmtN(n) { return n == null ? "–" : Number(n).toLocaleString(); }
  function fmtT(iso) { try { return new Date(iso).toLocaleString(); } catch (e) { return iso || ""; } }

  // ---------- auth
  function initAuth() {
    const bad = !C.CLIENT_ID || C.CLIENT_ID.startsWith("PASTE");
    $("cfgwarn").textContent = bad ? "Set CLIENT_ID in web/config.js first." : "";
    if (bad) { $("signin").disabled = true; return; }
    const wait = setInterval(() => {
      if (!window.google || !google.accounts) return;
      clearInterval(wait);
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: C.CLIENT_ID, scope: C.SCOPES,
        callback: (r) => {
          if (r.error) { msg("Sign-in failed: " + r.error); return; }
          token = r.access_token; onSignedIn();
        },
      });
    }, 200);
  }
  function signIn() { if (tokenClient) tokenClient.requestAccessToken({ prompt: "" }); }

  async function api(url, opts = {}) {
    if (!token) throw new Error("Not signed in");
    const headers = Object.assign({ Authorization: "Bearer " + token }, opts.headers || {});
    const r = await fetch(url, Object.assign({}, opts, { headers }));
    if (r.status === 401) { token = null; $("login").hidden = false; $("app").classList.add("hidden"); throw new Error("Session expired: sign in again"); }
    if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 160)}`);
    return r.status === 204 ? null : r.json();
  }

  // ---------- Drive helpers (folders and JSON files live under ROOT_FOLDER_ID)
  async function findInFolder(name, parent, mime) {
    let q = `name='${name.replace(/'/g, "\\'")}' and '${parent}' in parents and trashed=false`;
    if (mime) q += ` and mimeType='${mime}'`;
    const d = await api(`${DRIVE}/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,size,createdTime)&pageSize=200`);
    return d.files || [];
  }
  async function ensureFolder(name, parent) {
    const hit = (await findInFolder(name, parent, "application/vnd.google-apps.folder"))[0];
    if (hit) return hit.id;
    const f = await api(`${DRIVE}/files`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: [parent] }) });
    return f.id;
  }
  async function loadFolders() {
    const root = C.ROOT_FOLDER_ID;
    folders.root = root;
    folders.videos = await ensureFolder("videos", root);
    folders.feedback = await ensureFolder("feedback", root);
    folders.resource = await ensureFolder("resource", root);
  }
  async function readJsonByName(name, fallback) {
    const hit = (await findInFolder(name, C.ROOT_FOLDER_ID))[0];
    if (!hit) return { id: null, data: fallback };
    const r = await fetch(`${DRIVE}/files/${hit.id}?alt=media`, { headers: { Authorization: "Bearer " + token } });
    try { return { id: hit.id, data: await r.json() }; } catch (e) { return { id: hit.id, data: fallback }; }
  }
  async function writeJsonByName(name, obj) {
    const existing = (await findInFolder(name, C.ROOT_FOLDER_ID))[0];
    const body = JSON.stringify(obj, null, 2);
    if (existing) {
      return api(`${UPLOAD}/files/${existing.id}?uploadType=media`, { method: "PATCH",
        headers: { "Content-Type": "application/json" }, body });
    }
    return uploadNew(name, C.ROOT_FOLDER_ID, "application/json", new Blob([body], { type: "application/json" }));
  }
  async function uploadNew(name, parent, mime, blob) {
    const meta = { name, parents: [parent] };
    const form = new FormData();
    form.append("metadata", new Blob([JSON.stringify(meta)], { type: "application/json" }));
    form.append("file", new Blob([blob], { type: mime }));
    return api(`${UPLOAD}/files?uploadType=multipart&fields=id,name`, { method: "POST", body: form });
  }

  // ---------- Content sheet (A: date, B: title, C: content)
  async function loadContent() {
    const d = await api(`${SHEETS}/${C.CONTENT_SHEET_ID}/values/Content!A2:C500`);
    const rows = (d.values || []).map((r, i) => ({ row: i + 2, date: r[0] || "", title: r[1] || "", body: r[2] || "" }));
    const box = $("contentTable"); box.textContent = "";
    if (!rows.length) { box.textContent = "No rows yet. Add one below."; return rows; }
    const t = el("table"); const head = el("tr");
    ["Date", "Title", ""].forEach((h) => head.appendChild(el("th", h)));
    t.appendChild(head);
    rows.sort((a, b) => (a.date < b.date ? 1 : -1)).forEach((r) => {
      const tr = el("tr");
      tr.appendChild(el("td", r.date));
      tr.appendChild(el("td", r.title));
      const act = el("td");
      const b = el("button", "Edit", "ghost"); b.onclick = () => editRow(r);
      act.appendChild(b); tr.appendChild(act); t.appendChild(tr);
    });
    box.appendChild(t);
    return rows;
  }
  function editRow(r) {
    $("cDate").value = r.date; $("cTitle").value = r.title; $("cBody").value = r.body;
    $("cSave").dataset.row = r.row; window.scrollTo({ top: 0, behavior: "smooth" });
  }
  async function saveRow() {
    const row = [$("cDate").value, $("cTitle").value.trim(), $("cBody").value.trim()];
    if (!row[0] || !row[1]) { msg("Date and title are needed."); return; }
    const editing = $("cSave").dataset.row;
    if (editing) {
      await api(`${SHEETS}/${C.CONTENT_SHEET_ID}/values/Content!A${editing}:C${editing}?valueInputOption=USER_ENTERED`,
        { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: [row] }) });
    } else {
      await api(`${SHEETS}/${C.CONTENT_SHEET_ID}/values/Content!A:C:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: [row] }) });
    }
    delete $("cSave").dataset.row;
    $("cDate").value = $("cTitle").value = $("cBody").value = "";
    msg("Saved to Content");
    await loadContent();
  }

  // ---------- Videos (Drive videos/, previewed via authorised blob)
  async function loadVideos() {
    const q =`'${folders.videos}' in parents and trashed=false and mimeType contains 'video/'`;
    const d = await api(`${DRIVE}/files?q=${encodeURIComponent(q)}&fields=files(id,name,size,createdTime)&orderBy=createdTime desc&pageSize=100`);
    const list = $("videoList"); list.textContent = "";
    const sel = $("fVideo"); sel.textContent = "";
    if (!d.files.length) list.textContent = "No videos yet. The Claude session saves finished videos here.";
    d.files.forEach((f) => {
      const row = el("div", "", "row spread"); row.style.padding = "8px 0";
      row.appendChild(el("span", f.name));
      const b = el("button", "Preview", "ghost"); b.onclick = () => preview(f);
      row.appendChild(b); list.appendChild(row);
      const o = el("option", f.name); o.value = f.id; sel.appendChild(o);
    });
    return d.files;
  }
  async function preview(f) {
    const p = $("player"); p.hidden = false;
    const r = await fetch(`${DRIVE}/files/${f.id}?alt=media`, { headers: { Authorization: "Bearer " + token } });
    if (!r.ok) { msg("Could not load video"); return; }
    if (p.src) URL.revokeObjectURL(p.src);
    p.src = URL.createObjectURL(await r.blob());
    $("playerInfo").textContent = f.name;
  }

  // ---------- Live channel: views, subscribers, comments (YouTube read APIs, free quota)
  async function loadLive() {
    const ch = (await api(`${YT}/channels?part=id,statistics&mine=true`)).items[0];
    if (!ch) { $("liveAt").textContent = "No channel found for this account."; return; }
    $("subs").textContent = fmtN(ch.statistics.subscriberCount);
    $("totalViews").textContent = fmtN(ch.statistics.viewCount);
    const end = new Date(), start = new Date(Date.now() - 7 * 86400000);
    const ymd = (d) => d.toISOString().slice(0, 10);
    try {
      const a = await api(`${ANALYTICS}?ids=channel==MINE&startDate=${ymd(start)}&endDate=${ymd(end)}&metrics=views`);
      $("views").textContent = fmtN(a.columnHeaders && a.rows ? a.rows[0][0] : 0);
    } catch (e) { $("views").textContent = "–"; }
    $("liveAt").textContent = "Updated " + new Date().toLocaleTimeString();
    const c = await api(`${YT}/commentThreads?part=snippet&allThreadsRelatedToChannelId=${ch.id}&order=time&maxResults=15`);
    const box = $("comments"); box.textContent = "";
    $("newcomments").textContent = fmtN((c.items || []).length);
    (c.items || []).forEach((t) => {
      const s = t.snippet.topLevelComment.snippet;
      const card = el("div", "", "card");
      card.appendChild(el("div", s.authorDisplayName, "muted"));
      card.appendChild(el("div", s.textDisplay.replace(/<[^>]+>/g, "")));
      card.appendChild(el("div", fmtT(s.publishedAt), "muted"));
      box.appendChild(card);
    });
    if (!c.items || !c.items.length) box.textContent = "No comments yet.";
  }

  // ---------- Home: slots, notifications
  async function loadHome() {
    const rows = await loadContent().catch(() => []);
    const today = new Date().toISOString().slice(0, 10);
    const next = rows.filter((r) => r.date >= today).sort((a, b) => (a.date > b.date ? 1 : -1)).slice(0, 3);
    const s = $("slots"); s.textContent = "";
    if (!next.length) s.textContent = "No upcoming content rows. Add one in Content.";
    next.forEach((r) => s.appendChild(el("div", `${r.date} · ${r.title}`)));
    const n = await readJsonByName("notifications.json", []).catch(() => ({ data: [] }));
    const box = $("notes"); box.textContent = "";
    const items = (n.data || []).slice(-8).reverse();
    if (!items.length) box.textContent = "No notifications.";
    items.forEach((x) => { const row = el("div", x.text); row.style.padding = "6px 0"; row.appendChild(el("div", fmtT(x.at), "muted")); box.appendChild(row); });
  }

  // ---------- Feedback and learnings
  async function saveFeedback() {
    const id = $("fVideo").value, text = $("fText").value.trim();
    if (!id || !text) { msg("Pick a video and write feedback."); return; }
    const rec = { video: $("fVideo").selectedOptions[0].textContent, video_id: id,
      rating: $("fRating").value, text, at: new Date().toISOString() };
    await uploadNew(`feedback-${Date.now()}.json`, folders.feedback, "application/json",
      new Blob([JSON.stringify(rec, null, 2)], { type: "application/json" }));
    $("fText").value = ""; msg("Feedback saved; it is used for the next video.");
    loadLearnings();
  }
  async function loadLearnings() {
    const l = await readJsonByName("learnings.json", []).catch(() => ({ data: [] }));
    const box = $("learn"); box.textContent = "";
    const items = Array.isArray(l.data) ? l.data : [];
    if (!items.length) box.textContent = "Nothing yet. Each video you rate changes the next brief.";
    items.slice(-20).reverse().forEach((x) => {
      const c = el("div", "", "card");
      c.appendChild(el("div", x.change || x.text || JSON.stringify(x)));
      c.appendChild(el("div", (x.video ? x.video + " · " : "") + fmtT(x.at), "muted"));
      box.appendChild(c);
    });
  }

  // ---------- Settings (settings.json in root)
  async function loadSettings() {
    const s = await readJsonByName("settings.json", {}).catch(() => ({ data: {} }));
    settings = Object.assign({ replies: "default", delete: "default", voice: "record", poll_minutes: 5 }, s.data || {});
    $("sReplies").value = settings.replies; $("sDelete").value = settings.delete;
    $("sVoice").value = settings.voice; $("sPoll").value = String(settings.poll_minutes);
  }
  async function saveSettings() {
    settings = { replies: $("sReplies").value, delete: $("sDelete").value, voice: $("sVoice").value,
      poll_minutes: Number($("sPoll").value) };
    await writeJsonByName("settings.json", settings);
    msg("Settings saved");
    schedulePoll();
  }

  // ---------- Narration recording -> Drive resource/<date>/
  let rec = null, chunks = [];
  async function recStart() {
    const date = $("rDate").value; if (!date) { msg("Pick a date first."); return; }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    rec = new MediaRecorder(stream); chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.start(); $("recStart").disabled = true; $("recStop").disabled = false; $("recState").textContent = "Recording…";
  }
  async function recStop() {
    const date = $("rDate").value;
    await new Promise((res) => { rec.onstop = res; rec.stop(); rec.stream.getTracks().forEach((t) => t.stop()); });
    $("recStart").disabled = false; $("recStop").disabled = true;
    const blob = new Blob(chunks, { type: "audio/webm" });
    const dateF = await ensureFolder(date, folders.resource);
    await uploadNew(`narration-${Date.now()}.webm`, dateF, "audio/webm", blob);
    $("recState").textContent = "Saved to resource/" + date; msg("Narration saved to Drive");
  }

  // ---------- Live polling (interval from settings) and navigation
  let pollTimer = null;
  function schedulePoll() {
    clearInterval(pollTimer);
    const mins = Number(settings.poll_minutes || 5);
    pollTimer = setInterval(() => loadLive().catch(() => {}), mins * 60000);
  }
  function show(page) {
    document.querySelectorAll("[data-page]").forEach((s) => s.classList.toggle("hidden", s.dataset.page !== page));
    document.querySelectorAll("nav button").forEach((b) => b.setAttribute("aria-current", b.dataset.tab === page ? "page" : "false"));
    const run = { home: loadHome, content: loadContent, videos: loadVideos, publish: () => window.StudioPublish.render(), live: loadLive, feedback: async () => { await loadVideos(); await loadLearnings(); }, settings: loadSettings };
    (run[page] || (() => {}))().catch((e) => msg(e.message));
  }
  async function onSignedIn() {
    $("login").hidden = true; $("app").classList.remove("hidden"); $("tabs").classList.remove("hidden");
    $("signout").hidden = false; $("who").textContent = "Signed in";
    try {
      await loadFolders(); await loadSettings(); schedulePoll(); show("home");
    } catch (e) { msg(e.message); }
  }

  // ---------- shared helpers for publish.js
  window.Studio = {
    api, msg, el, fmtT, token: () => token, folders: () => folders,
    readJsonByName, writeJsonByName, uploadNew, findInFolder, ensureFolder, DRIVE, UPLOAD,
    refreshVideos: () => loadVideos(),
  };

  // ---------- wiring
  $("signin").onclick = signIn;
  $("signout").onclick = () => { if (token) google.accounts.oauth2.revoke(token, () => {}); token = null; location.reload(); };
  $("cSave").onclick = () => saveRow().catch((e) => msg(e.message));
  $("refreshLive").onclick = () => loadLive().catch((e) => msg(e.message));
  $("fSave").onclick = () => saveFeedback().catch((e) => msg(e.message));
  $("sSave").onclick = () => saveSettings().catch((e) => msg(e.message));
  $("recStart").onclick = () => recStart().catch((e) => msg(e.message));
  $("recStop").onclick = () => recStop().catch((e) => msg(e.message));
  document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => show(b.dataset.tab)));
  document.querySelectorAll("[data-go]").forEach((b) => (b.onclick = () => show(b.dataset.go)));
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  initAuth();
})();
