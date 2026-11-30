/* Studio dashboard: browser-only (Google sign-in, Drive, Sheets, YouTube). No server, no paid service.
   All user-visible text goes through textContent (no HTML injection). */
(function () {
  "use strict";
  const C = window.STUDIO_CONFIG || {};
  const $ = (id) => document.getElementById(id);
  const DRIVE = "https://www.googleapis.com/drive/v3";
  const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
  const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
  const YT = "https://www.googleapis.com/youtube/v3";
  const ANALYTICS = "https://youtubeanalytics.googleapis.com/v2/reports";
  const AUTH_KEY = "studio.auth";
  const FOLDER_MIME = "application/vnd.google-apps.folder";

  let token = null, tokenClient = null, folders = {}, settings = {}, page = "home";

  // ---------- small helpers
  function msg(text) {
    const t = $("toast"); t.textContent = text; t.hidden = false;
    clearTimeout(msg.t); msg.t = setTimeout(() => (t.hidden = true), 3500);
  }
  function el(tag, text, cls) {
    const e = document.createElement(tag);
    if (text !== undefined && text !== null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  function empty(box, text) { box.textContent = ""; box.appendChild(el("div", text, "empty")); }
  const fmtN = (n) => (n == null ? "–" : Number(n).toLocaleString());
  const fmtT = (iso) => { try { return new Date(iso).toLocaleString(); } catch (e) { return iso || ""; } };
  const todayIST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  function store(k, v) { try { v === undefined ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  function guard(fn) { return (...args) => Promise.resolve().then(() => fn(...args)).catch((e) => msg(e.message || String(e))); }

  // ---------- auth (token kept until it expires, so reloads stay signed in)
  function initAuth() {
    const bad = !C.CLIENT_ID || C.CLIENT_ID.startsWith("PASTE");
    $("cfgwarn").textContent = bad ? "Set CLIENT_ID in web/config.js first." : "";
    $("signin").disabled = true;                     // enabled once Google sign-in has loaded
    $("signin").textContent = bad ? "Sign in with Google" : "Loading…";
    const saved = load(AUTH_KEY);
    if (saved && saved.token && saved.exp > Date.now() + 60e3) { token = saved.token; onSignedIn(); }
    const wait = setInterval(() => {
      if (!window.google || !google.accounts || !google.accounts.oauth2) return;
      clearInterval(wait);
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: C.CLIENT_ID, scope: C.SCOPES,
        callback: (r) => {
          if (r.error) { msg("Sign-in failed: " + r.error); return; }
          token = r.access_token;
          store(AUTH_KEY, { token, exp: Date.now() + (Number(r.expires_in) || 3600) * 1000 });
          onSignedIn();
        },
        error_callback: (e) => msg("Sign-in was closed or blocked: " + (e && e.type || "unknown")),
      });
      if (!bad) { $("signin").disabled = false; $("signin").textContent = "Sign in with Google"; }
    }, 150);
  }
  function signIn() {
    if (!tokenClient) return msg("Google sign-in is still loading, try again in a moment.");
    tokenClient.requestAccessToken({ prompt: token ? "" : "consent" });
  }
  function signOut() {
    if (token && window.google && google.accounts) google.accounts.oauth2.revoke(token, () => {});
    token = null; store(AUTH_KEY); location.reload();
  }
  function showSignedOut(reason) {
    token = null; store(AUTH_KEY);
    $("login").hidden = false; $("app").hidden = true; $("tabs").hidden = true; $("signout").hidden = true; $("who").textContent = "";
    if (reason) msg(reason);
  }

  async function api(url, opts = {}) {
    if (!token) throw new Error("Please sign in");
    const headers = Object.assign({ Authorization: "Bearer " + token }, opts.headers || {});
    const r = await fetch(url, Object.assign({}, opts, { headers }));
    if (r.status === 401) { showSignedOut("Your session ended. Please sign in again."); throw new Error("Session expired"); }
    if (!r.ok) {
      let detail = ""; try { detail = (await r.json()).error.message; } catch (e) {}
      throw new Error(`${r.status} ${detail || r.statusText}`.trim());
    }
    return r.status === 204 ? null : r.json();
  }
  async function fileBlob(id) {
    const r = await fetch(`${DRIVE}/files/${id}?alt=media`, { headers: { Authorization: "Bearer " + token } });
    if (!r.ok) throw new Error("Could not read the file from Drive");
    return r.blob();
  }

  // ---------- Drive (everything under ROOT_FOLDER_ID)
  const qs = (s) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  async function findInFolder(name, parent, mime) {
    let q = `'${parent}' in parents and trashed=false`;
    if (name) q += ` and name='${qs(name)}'`;
    if (mime) q += ` and mimeType='${mime}'`;
    const d = await api(`${DRIVE}/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,size,createdTime)&orderBy=createdTime desc&pageSize=200`);
    return d.files || [];
  }
  async function ensureFolder(name, parent) {
    const hit = (await findInFolder(name, parent, FOLDER_MIME))[0];
    if (hit) return hit.id;
    const f = await api(`${DRIVE}/files`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parent] }) });
    return f.id;
  }
  async function loadFolders() {
    const root = C.ROOT_FOLDER_ID;
    const names = ["videos", "feedback", "resource", "requests", "thumbnails"];
    const ids = await Promise.all(names.map((n) => ensureFolder(n, root)));
    folders = { root };
    names.forEach((n, i) => (folders[n] = ids[i]));
  }
  async function readJsonByName(name, fallback, parent) {
    const hit = (await findInFolder(name, parent || C.ROOT_FOLDER_ID))[0];
    if (!hit) return { id: null, data: fallback };
    try { return { id: hit.id, data: JSON.parse(await (await fileBlob(hit.id)).text()) }; }
    catch (e) { return { id: hit.id, data: fallback }; }
  }
  async function writeJsonByName(name, obj, parent) {
    parent = parent || C.ROOT_FOLDER_ID;
    const existing = (await findInFolder(name, parent))[0];
    const body = JSON.stringify(obj, null, 2);
    if (existing) {
      return api(`${UPLOAD}/files/${existing.id}?uploadType=media`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body });
    }
    return uploadNew(name, parent, "application/json", new Blob([body], { type: "application/json" }));
  }
  async function uploadNew(name, parent, mime, blob) {
    const form = new FormData();
    form.append("metadata", new Blob([JSON.stringify({ name, parents: [parent] })], { type: "application/json" }));
    form.append("file", new Blob([blob], { type: mime }));
    return api(`${UPLOAD}/files?uploadType=multipart&fields=id,name`, { method: "POST", body: form });
  }

  // ---------- HOME: on-demand requests, stats, notifications, learnings
  function segValue(id) { const b = $(id).querySelector('[aria-pressed="true"]'); return b ? b.dataset.v : ""; }
  function wireSeg(box, onPick) {
    box.querySelectorAll("button").forEach((b) => (b.onclick = () => {
      box.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      if (onPick) onPick(b.dataset.v);
    }));
  }
  async function sendRequest() {
    const topic = $("reqTopic").value.trim();
    if (!topic) return msg("Write a topic first.");
    const req = { kind: segValue("reqKind") || "short", topic, notes: $("reqNotes").value.trim(),
      status: "pending", created_at: new Date().toISOString() };
    await uploadNew(`req-${Date.now()}.json`, folders.requests, "application/json", new Blob([JSON.stringify(req, null, 2)]));
    $("reqTopic").value = ""; $("reqNotes").value = "";
    msg("Requested. Claude will pick it up at its next check.");
    await loadRequests();
  }
  async function loadRequests() {
    const files = await findInFolder("", folders.requests);
    const box = $("reqList");
    if (!files.length) return empty(box, "No requests yet.");
    const items = await Promise.all(files.slice(0, 10).map(async (f) => {
      try { return JSON.parse(await (await fileBlob(f.id)).text()); } catch (e) { return null; }
    }));
    box.textContent = "";
    items.filter(Boolean).forEach((r) => {
      const row = el("div", "", "item");
      const left = el("div");
      left.appendChild(el("div", r.topic));
      left.appendChild(el("div", `${r.kind === "long" ? "Long video" : "Short"} · ${fmtT(r.created_at)}${r.note ? " · " + r.note : ""}`, "muted"));
      row.appendChild(left);
      const cls = { done: "ok", failed: "bad", working: "warn" }[r.status] || "";
      row.appendChild(el("span", { pending: "Waiting", working: "In progress", done: "Done", failed: "Failed" }[r.status] || r.status, "pill " + cls));
      box.appendChild(row);
    });
  }
  let suggestions = [];
  async function loadSuggestions() {
    const data = (await readJsonByName("topic_suggestions.json", [])).data;
    suggestions = Array.isArray(data) ? data.slice(0, 5) : [];
    const sel = $("reqSuggest"); sel.length = 1;
    suggestions.forEach((x, i) => { const o = el("option", `${x.topic}${x.kind === "long" ? " (long)" : ""}`); o.value = String(i); sel.appendChild(o); });
    sel.options[0].textContent = suggestions.length ? "Choose a suggestion, or write your own below" : "Suggestions appear after Claude's next run";
  }
  function pickSuggestion() {
    const x = suggestions[Number($("reqSuggest").value)];
    if (!x) return;
    $("reqTopic").value = x.topic || ""; $("reqNotes").value = x.description || "";
    $("reqKind").querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === (x.kind === "long" ? "long" : "short"))));
  }

  // What a day still needs: one image per image prompt in the brief, plus a voice (unless voice is Automatic)
  async function dayNeeds(folderId) {
    const files = await findInFolder("", folderId);
    const images = files.filter((f) => f.mimeType.startsWith("image/")).length;
    const voice = files.some((f) => f.mimeType.startsWith("audio/") || /\.(webm|m4a|mp3|wav)$/i.test(f.name));
    let wanted = 0, hasBrief = false;
    for (const fmt of ["short", "long"]) {
      const b = files.find((f) => f.name === `brief-${fmt}.json`);
      if (!b) continue;
      hasBrief = true;
      try { wanted = Math.max(wanted, (JSON.parse(await (await fileBlob(b.id)).text()).image_prompts || []).length); } catch (e) {}
    }
    const missing = [];
    if (hasBrief && images < Math.max(wanted, 1)) missing.push(`${Math.max(wanted, 1) - images} more image${Math.max(wanted, 1) - images === 1 ? "" : "s"} (name them 01, 02, …)`);
    if (hasBrief && !voice && settings.voice !== "auto") missing.push("your voice recording");
    return { hasBrief, images, wanted, voice, missing };
  }
  async function loadNeeds() {
    const d = await api(`${SHEETS}/${C.CONTENT_SHEET_ID}/values/Content!A2:C500`).catch(() => ({ values: [] }));
    const today = todayIST(), soon = new Date(Date.now() + 8 * 864e5).toISOString().slice(0, 10);
    const rows = (d.values || []).filter((r) => r[0] >= today && r[0] <= soon);
    const box = $("needs"); box.textContent = "";
    for (const r of rows) {
      const fid = (await findInFolder(r[0], folders.resource, FOLDER_MIME))[0];
      if (!fid) continue;
      const n = await dayNeeds(fid.id);
      if (!n.missing.length) continue;
      const row = el("div", "", "item");
      const left = el("div"); left.appendChild(el("div", `${r[0]} · ${r[1] || ""}`)); left.appendChild(el("div", "Needs " + n.missing.join(" and "), "muted"));
      const go = el("button", "Upload", "btn");
      go.onclick = guard(async () => { show("plan"); await openDay({ date: r[0], title: r[1] || r[0], body: r[2] || "" }); });
      row.appendChild(left); row.appendChild(go); box.appendChild(row);
    }
    $("needsCard").hidden = !box.children.length;
  }

  async function loadHome() {
    loadRequests().catch((e) => msg(e.message));
    loadSuggestions().catch(() => {});
    loadNeeds().catch(() => {});
    const n = await readJsonByName("notifications.json", []);
    const nb = $("notes"); const notes = (n.data || []).slice(-8).reverse();
    if (!notes.length) empty(nb, "Nothing new."); else { nb.textContent = ""; notes.forEach((x) => { const d = el("div"); d.appendChild(el("div", x.text)); d.appendChild(el("div", fmtT(x.at), "muted")); nb.appendChild(d); }); }
    const l = await readJsonByName("learnings.json", []);
    const lb = $("learn"); const items = Array.isArray(l.data) ? l.data.slice(-6).reverse() : [];
    if (!items.length) empty(lb, "Rate a video under Videos; each note shapes the next one."); else { lb.textContent = ""; items.forEach((x) => { const d = el("div"); d.appendChild(el("div", x.change || x.text)); d.appendChild(el("div", (x.video ? x.video + " · " : "") + fmtT(x.at), "muted")); lb.appendChild(d); }); }
    loadStats().catch(() => {});
  }

  // ---------- PLAN: content sheet rows, per-day resources, brief, recording
  let rowsCache = [];
  async function loadRows() {
    const d = await api(`${SHEETS}/${C.CONTENT_SHEET_ID}/values/Content!A2:C500`);
    rowsCache = (d.values || []).map((r, i) => ({ row: i + 2, date: r[0] || "", title: r[1] || "", body: r[2] || "" }))
      .filter((r) => r.date || r.title);
    const box = $("rows");
    if (!rowsCache.length) return empty(box, "No content yet. Tap + Add to plan a video.");
    box.textContent = "";
    const today = todayIST();
    rowsCache.sort((a, b) => (a.date < b.date ? -1 : 1)).forEach((r) => {
      const row = el("div", "", "item");
      const left = el("div"); left.style.flex = "1"; left.style.cursor = "pointer";
      left.appendChild(el("div", r.title || "(no title)"));
      left.appendChild(el("div", r.date + (r.date === today ? " · today" : r.date < today ? " · past" : ""), "muted"));
      left.onclick = guard(() => openDay(r));
      const edit = el("button", "Edit", "ghost"); edit.onclick = () => editRow(r);
      row.appendChild(left); row.appendChild(edit); box.appendChild(row);
    });
  }
  function editRow(r) {
    $("rowEditor").hidden = false;
    $("rowEditorTitle").textContent = r ? "Edit content" : "Add content";
    $("cDate").value = r ? r.date : todayIST(); $("cTitle").value = r ? r.title : ""; $("cBody").value = r ? r.body : "";
    $("cSave").dataset.row = r ? r.row : "";
    $("rowEditor").scrollIntoView({ behavior: "smooth" });
  }
  async function saveRow() {
    const row = [$("cDate").value, $("cTitle").value.trim(), $("cBody").value.trim()];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row[0]) || !row[1]) return msg("Date and title are needed.");
    const n = $("cSave").dataset.row;
    const opts = { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: [row] }) };
    if (n) await api(`${SHEETS}/${C.CONTENT_SHEET_ID}/values/Content!A${n}:C${n}?valueInputOption=RAW`, Object.assign({ method: "PUT" }, opts));
    else await api(`${SHEETS}/${C.CONTENT_SHEET_ID}/values/Content!A:C:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, Object.assign({ method: "POST" }, opts));
    $("rowEditor").hidden = true; msg("Saved to the Content sheet"); await loadRows();
  }

  let dayFolder = null, dayDate = "";
  async function openDay(r) {
    dayDate = r.date; dayFolder = await ensureFolder(r.date, folders.resource);
    $("dayPanel").hidden = false; $("dayTitle").textContent = r.title; $("dayName").textContent = r.date;
    await Promise.all([loadDayFiles(), loadBrief()]);
    await renderDayNeeds();
    $("dayPanel").scrollIntoView({ behavior: "smooth" });
  }
  async function renderDayNeeds() {
    const n = await dayNeeds(dayFolder), box = $("dayNeeds"); box.textContent = "";
    if (!n.hasBrief) return;
    box.appendChild(el("div", n.missing.length ? "Still needed: " + n.missing.join(" and ") + "." : "All resources are in. Claude builds the video at its next run.", n.missing.length ? "need" : "pill ok"));
  }
  async function loadDayFiles() {
    const files = (await findInFolder("", dayFolder)).filter((f) => !f.name.startsWith("brief"));
    const box = $("dayFiles");
    if (!files.length) return empty(box, "No resources yet. Upload images and record or upload the voice.");
    box.textContent = "";
    files.forEach((f) => {
      const kind = f.mimeType.startsWith("image/") ? "Image" : f.mimeType.startsWith("audio/") || f.name.endsWith(".webm") ? "Voice" : f.mimeType.startsWith("video/") ? "Clip" : "File";
      const row = el("div", "", "item"); row.appendChild(el("span", f.name)); row.appendChild(el("span", kind, "pill")); box.appendChild(row);
    });
  }
  function copyBlock(title, lines) {
    const wrap = el("div");
    wrap.appendChild(el("h3", title));
    (lines || []).forEach((t) => {
      const p = el("pre", t); const b = el("button", "Copy", "ghost");
      b.onclick = () => navigator.clipboard.writeText(t).then(() => msg("Copied"), () => msg("Copy failed"));
      wrap.appendChild(p); wrap.appendChild(b);
    });
    return wrap;
  }
  async function loadBrief() {
    const box = $("dayBrief"); box.textContent = "";
    let found = false;
    for (const fmt of ["short", "long"]) {
      const b = (await readJsonByName(`brief-${fmt}.json`, null, dayFolder)).data;
      if (!b) continue;
      found = true;
      box.appendChild(el("h3", (fmt === "short" ? "Short" : "Long video") + (b.style ? " · style: " + b.style : "")));
      const seo = b.seo || {};
      if (seo.title_options) box.appendChild(copyBlock("Title options", seo.title_options));
      if (b.hooks) box.appendChild(copyBlock("Hooks", b.hooks));
      if (b.narration) box.appendChild(copyBlock("Script (read this when recording)", [b.narration.join("\n\n")]));
      if (b.thumbnail_prompts) box.appendChild(copyBlock("Thumbnail image prompts", b.thumbnail_prompts));
      if (b.image_prompts) box.appendChild(copyBlock("Scene image prompts (name files 01, 02, … in order)", b.image_prompts));
      if (b.background_prompts) box.appendChild(copyBlock("Background prompts", b.background_prompts));
    }
    if (!found) box.appendChild(el("div", "Claude has not written the script for this day yet. It appears here when ready.", "empty"));
  }
  async function uploadDayFiles(files) {
    if (!dayFolder) return;
    for (const f of files) {
      msg(`Uploading ${f.name}…`);
      await uploadNew(f.name, dayFolder, f.type || "application/octet-stream", f);
    }
    $("dayUpload").value = ""; msg("Uploaded to your Drive"); await loadDayFiles(); await renderDayNeeds();
  }
  let rec = null, chunks = [];
  async function recStart() {
    if (!navigator.mediaDevices || !window.MediaRecorder) return msg("Recording is not supported in this browser. Upload a voice file instead.");
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    rec = new MediaRecorder(stream); chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.start();
    $("recStart").disabled = true; $("recStop").disabled = false;
    $("recState").textContent = ""; const dot = el("span", "", "rec"); $("recState").appendChild(dot); $("recState").appendChild(document.createTextNode(" Recording"));
  }
  async function recStop() {
    await new Promise((res) => { rec.onstop = res; rec.stop(); });
    rec.stream.getTracks().forEach((t) => t.stop());
    $("recStart").disabled = false; $("recStop").disabled = true; $("recState").textContent = "Saving…";
    const type = rec.mimeType || "audio/webm";
    const ext = type.includes("mp4") ? "m4a" : "webm";
    await uploadNew(`voice-${Date.now()}.${ext}`, dayFolder, type, new Blob(chunks, { type }));
    $("recState").textContent = "Saved to your Drive"; await loadDayFiles(); await renderDayNeeds();
  }

  // ---------- VIDEOS: preview + feedback (publish list is publish.js)
  let playing = null;
  async function openPlayer(item) {
    playing = item;
    $("playerCard").hidden = false; $("playerTitle").textContent = item.title || item.name;
    const p = $("player"); if (p.src) URL.revokeObjectURL(p.src);
    p.removeAttribute("src"); msg("Loading video…");
    p.src = URL.createObjectURL(await fileBlob(item.video_id));
    $("playerCard").scrollIntoView({ behavior: "smooth" });
  }
  async function saveFeedback() {
    if (!playing) return msg("Open a video first.");
    const text = $("fText").value.trim(), rating = segValue("fRating");
    if (!text && !rating) return msg("Pick a rating or write a note.");
    const rec = { video: playing.title || playing.name, video_id: playing.video_id, rating, text, at: new Date().toISOString() };
    await uploadNew(`feedback-${Date.now()}.json`, folders.feedback, "application/json", new Blob([JSON.stringify(rec, null, 2)]));
    $("fText").value = ""; $("fRating").querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", "false"));
    msg("Thanks. Claude uses this for the next video.");
  }
  async function archiveSweep(items) {
    const old = Object.values(items).filter((it) => it.state === "uploaded" && it.uploaded_at && Date.now() - new Date(it.uploaded_at) >= 30 * 864e5 && !it.archived);
    if (!old.length) return [];
    if (settings.delete !== "automatic") return old;       // Default: the owner confirms each one
    for (const it of old) await trashVideo(it, true);
    return [];
  }
  async function trashVideo(it, auto) {
    await api(`${DRIVE}/files/${it.video_id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }) });
    const q = await readJsonByName("queue.json", { items: {} });
    const items = (q.data && q.data.items) || {};
    if (items[it.video_id]) items[it.video_id] = Object.assign({}, items[it.video_id], { archived: true, archived_at: new Date().toISOString() });
    await writeJsonByName("queue.json", { items });
    if (!auto) msg("Moved to Drive trash (recoverable for 30 days)");
  }

  // ---------- CHANNEL: stats and comments with replies
  async function loadStats() {
    const ch = ((await api(`${YT}/channels?part=id,statistics&mine=true`)).items || [])[0];
    if (!ch) return null;
    $("subs").textContent = $("subsHome").textContent = fmtN(ch.statistics.subscriberCount);
    $("totalViews").textContent = fmtN(ch.statistics.viewCount);
    const ymd = (d) => d.toISOString().slice(0, 10);
    try {
      const a = await api(`${ANALYTICS}?ids=channel==MINE&startDate=${ymd(new Date(Date.now() - 7 * 864e5))}&endDate=${ymd(new Date())}&metrics=views`);
      $("views").textContent = fmtN(a.rows && a.rows[0] ? a.rows[0][0] : 0);
    } catch (e) { $("views").textContent = "–"; }
    return ch;
  }
  function draftReply(c) {
    const name = (c.authorDisplayName || "").trim();
    const greet = name ? `Thanks ${name}!` : "Thanks for watching!";
    return greet + ((c.textDisplay || "").includes("?") ? " Good question. I will cover it in an upcoming video." : " Glad it helped. More soon.");
  }
  async function postReply(parentId, text) {
    return api(`${YT}/comments?part=snippet`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ snippet: { parentId, textOriginal: text } }) });
  }
  async function loadLive() {
    const ch = await loadStats();
    $("liveAt").textContent = "Updated " + new Date().toLocaleTimeString();
    const box = $("comments");
    if (!ch) return empty(box, "No YouTube channel found for this account.");
    const c = await api(`${YT}/commentThreads?part=snippet&allThreadsRelatedToChannelId=${ch.id}&order=time&maxResults=15`);
    const threads = c.items || [];
    if (!threads.length) return empty(box, "No comments yet.");
    const drafts = (await readJsonByName("reply_drafts.json", {})).data || {};
    const replied = (await readJsonByName("replied.json", {})).data || {};
    box.textContent = "";
    for (const t of threads) {
      const s = t.snippet.topLevelComment.snippet, id = t.snippet.topLevelComment.id;
      const card = el("div");
      card.appendChild(el("div", s.authorDisplayName, "muted"));
      card.appendChild(el("div", (s.textDisplay || "").replace(/<[^>]+>/g, "")));
      const own = s.authorChannelId && s.authorChannelId.value === ch.id;
      if (own) { card.appendChild(el("span", "Your comment", "pill")); box.appendChild(card); continue; }
      const done = replied[id] || t.snippet.totalReplyCount > 0;
      if (done) { card.appendChild(el("span", "Replied", "pill ok")); box.appendChild(card); continue; }
      const draft = drafts[id] || draftReply(s);
      if (settings.replies === "automatic") {
        try { await postReply(id, draft); replied[id] = new Date().toISOString(); card.appendChild(el("span", "Auto-replied", "pill ok")); }
        catch (e) { card.appendChild(el("span", "Reply failed: " + e.message, "pill bad")); }
      } else {
        const ta = el("textarea"); ta.value = draft; card.appendChild(ta);
        const b = el("button", "Post reply", "btn");
        b.onclick = guard(async () => { await postReply(id, ta.value.trim()); replied[id] = new Date().toISOString(); await writeJsonByName("replied.json", replied); msg("Reply posted"); loadLive(); });
        card.appendChild(b);
      }
      box.appendChild(card);
    }
    if (settings.replies === "automatic") await writeJsonByName("replied.json", replied);
  }

  // ---------- SETTINGS
  const DEFAULTS = { replies: "default", delete: "default", voice: "record", poll_minutes: 5 };
  async function loadSettings() {
    const s = await readJsonByName("settings.json", {});
    settings = Object.assign({}, DEFAULTS, s.data || {});
    if (settings.voice === "browser") settings.voice = "auto";
    document.querySelectorAll("[data-setting]").forEach((box) => {
      const key = box.dataset.setting;
      box.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(String(settings[key]) === b.dataset.v)));
      wireSeg(box);
    });
  }
  async function saveSettings() {
    const next = {};
    document.querySelectorAll("[data-setting]").forEach((box) => {
      const b = box.querySelector('[aria-pressed="true"]'); const k = box.dataset.setting;
      next[k] = k === "poll_minutes" ? Number(b ? b.dataset.v : 5) : (b ? b.dataset.v : DEFAULTS[k]);
    });
    settings = next; await writeJsonByName("settings.json", settings); msg("Settings saved"); schedulePoll();
  }

  // ---------- navigation and start
  let pollTimer = null;
  function schedulePoll() {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => { if (page === "channel") loadLive().catch(() => {}); }, Number(settings.poll_minutes || 5) * 60e3);
  }
  function show(next) {
    page = next;
    document.querySelectorAll("[data-page]").forEach((s) => (s.hidden = s.dataset.page !== next));
    document.querySelectorAll("nav button").forEach((b) => b.setAttribute("aria-current", b.dataset.tab === next ? "page" : "false"));
    const run = { home: loadHome, plan: loadRows, videos: () => window.StudioPublish.render(), channel: loadLive, settings: loadSettings };
    Promise.resolve().then(run[next]).catch((e) => msg(e.message));
    window.scrollTo({ top: 0 });
  }
  async function onSignedIn() {
    $("login").hidden = true; $("app").hidden = false; $("tabs").hidden = false; $("signout").hidden = false;
    try {
      const me = await api(`${DRIVE}/about?fields=user(displayName,emailAddress)`);
      $("who").textContent = me.user.displayName || me.user.emailAddress || "Signed in";
      await loadFolders(); await loadSettings(); schedulePoll(); show(page);
    } catch (e) { msg(e.message); }
  }

  window.Studio = {
    api, msg, el, fmtT, empty, guard, token: () => token, folders: () => folders, settings: () => settings,
    readJsonByName, writeJsonByName, uploadNew, findInFolder, ensureFolder, fileBlob, openPlayer, archiveSweep, trashVideo,
    DRIVE, UPLOAD,
  };

  $("signin").onclick = signIn;
  $("signout").onclick = signOut;
  wireSeg($("reqKind")); wireSeg($("fRating"));
  $("reqSuggest").onchange = pickSuggestion;
  $("reqSend").onclick = guard(sendRequest);
  $("newRow").onclick = () => editRow(null);
  $("cCancel").onclick = () => ($("rowEditor").hidden = true);
  $("cSave").onclick = guard(saveRow);
  $("dayClose").onclick = () => ($("dayPanel").hidden = true);
  $("dayUpload").onchange = guard((e) => uploadDayFiles(Array.from(e.target.files)));
  $("recStart").onclick = guard(recStart);
  $("recStop").onclick = guard(recStop);
  $("playerClose").onclick = () => { $("playerCard").hidden = true; $("player").pause(); };
  $("fSave").onclick = guard(saveFeedback);
  $("refreshLive").onclick = guard(loadLive);
  $("sSave").onclick = guard(saveSettings);
  document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => show(b.dataset.tab)));
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  initAuth();
})();
