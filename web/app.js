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
  function msg(text, kind) {                                       // kind: "error" | "ok" | undefined
    const t = $("toast"); t.textContent = text; t.dataset.kind = kind || ""; t.hidden = false;
    clearTimeout(msg.t); msg.t = setTimeout(() => (t.hidden = true), kind === "error" ? 6000 : 3500);
  }
  function el(tag, text, cls) {
    const e = document.createElement(tag);
    if (text !== undefined && text !== null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  function empty(box, text) { box.textContent = ""; box.appendChild(el(box.tagName === "UL" ? "li" : "div", text, "empty")); }
  const fmtN = (n) => (n == null ? "–" : Number(n).toLocaleString());
  const fmtT = (iso) => { try { return new Date(iso).toLocaleString(); } catch (e) { return iso || ""; } };
  const fmtD = (d) => { try { return new Date(d + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }); } catch (e) { return d; } };
  const todayIST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  function store(k, v) { try { v === undefined ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  // Wraps a click/change handler: the button that started it shows a busy state and cannot be pressed twice.
  function guard(fn) {
    return (...args) => {
      const ev = args[0], btn = ev && ev.currentTarget instanceof HTMLButtonElement ? ev.currentTarget : null;
      if (btn) { if (btn.getAttribute("aria-busy") === "true") return; btn.setAttribute("aria-busy", "true"); btn.disabled = true; }
      return Promise.resolve().then(() => fn(...args)).catch((e) => msg(e.message || String(e), "error"))
        .finally(() => { if (btn) { btn.removeAttribute("aria-busy"); btn.disabled = false; } });
    };
  }
  function ago(iso) {
    const mins = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60e3));
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins} min ago`;
    if (mins < 48 * 60) return `${Math.round(mins / 60)} h ago`;
    return `${Math.round(mins / 1440)} days ago`;
  }

  // ---------- auth
  // Preferred: server session (web/api/auth.js keeps an encrypted refresh token in an httpOnly cookie), so the
  // dashboard stays signed in across reloads and days; the 1-hour access token lives in memory only and is renewed
  // before it expires. Fallback (GOOGLE_CLIENT_SECRET not set on Vercel yet): Google's browser token client, with
  // the account remembered so signing in again is one click without the consent screen.
  const HINT_KEY = "studio.hint";
  let mode = "checking", tokenExp = 0, renewTimer = null, renewing = null;
  function setToken(t, expiresIn) {
    token = t; tokenExp = Date.now() + (Number(expiresIn) || 3600) * 1000;
    const sw = "serviceWorker" in navigator ? navigator.serviceWorker.controller : null;
    if (sw) sw.postMessage({ type: "token", token });             // video streaming always uses the current token
    clearTimeout(renewTimer);
    if (mode === "server") renewTimer = setTimeout(() => renew().catch(() => {}), Math.max(30e3, tokenExp - Date.now() - 5 * 60e3));
    else store(AUTH_KEY, { token, exp: tokenExp });
  }
  async function authCall(action, method, body) {
    const r = await fetch(`api/auth?action=${action}`, { method, credentials: "same-origin", cache: "no-store",
      headers: method === "POST" ? { "Content-Type": "application/json", "X-Studio": "1" } : {}, body: body ? JSON.stringify(body) : undefined });
    let data = {}; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data };
  }
  async function renew() {                                          // one renewal at a time
    if (mode !== "server") return false;
    if (!renewing) renewing = authCall("token", "GET").then((r) => {
      if (r.status === 200 && r.data.access_token) { setToken(r.data.access_token, r.data.expires_in); return true; }
      return false;
    }).catch(() => false).finally(() => { renewing = null; });
    return renewing;
  }
  function setBoot(state) {                                         // checking | signedout
    document.body.dataset.auth = state;
    $("login").hidden = state !== "signedout";
    $("boot").hidden = state !== "checking";
  }
  async function initAuth() {
    const bad = !C.CLIENT_ID || C.CLIENT_ID.startsWith("PASTE");
    $("cfgwarn").textContent = bad ? "Set CLIENT_ID in web/config.js first." : "";
    $("signin").disabled = true; $("signin").textContent = "Loading…";
    setBoot("checking");
    let server = { status: 0, data: {} };
    try { server = await authCall("token", "GET"); } catch (e) {}
    // Server mode only when the function answered as a working, configured one (200 = session, 401 = no session).
    // 501 (no secret yet), 404 (no functions, e.g. local preview), 5xx (function broken) or no answer: browser sign-in,
    // so a broken deploy can never lock the owner out.
    mode = server.status === 200 || server.status === 401 ? "server" : "browser";
    if (mode === "server" && server.status === 200 && server.data.access_token) { setToken(server.data.access_token, server.data.expires_in); onSignedIn(); }
    else if (mode === "browser") {
      const saved = load(AUTH_KEY);
      if (saved && saved.token && saved.exp > Date.now() + 60e3) { setToken(saved.token, (saved.exp - Date.now()) / 1000); onSignedIn(); }
    }
    if (!token) setBoot("signedout");
    const hint = load(HINT_KEY);
    const wait = setInterval(() => {
      if (!window.google || !google.accounts || !google.accounts.oauth2) return;
      clearInterval(wait);
      if (mode === "server") {
        tokenClient = google.accounts.oauth2.initCodeClient({
          client_id: C.CLIENT_ID, scope: C.SCOPES, ux_mode: "popup", login_hint: hint || undefined,
          // This sign-in only happens when there is no stored session, so always ask once for consent: Google returns
          // the long-lived refresh token only with a fresh consent, otherwise the owner would be stuck on hourly sign-ins.
          prompt: "consent",
          callback: (r) => {
            if (r.error) { msg("Sign-in failed: " + r.error); return; }
            authCall("exchange", "POST", { code: r.code, client_id: C.CLIENT_ID }).then((x) => {
              if (x.status !== 200 || !x.data.access_token) { msg("Sign-in failed. Please try again."); return; }
              if (!x.data.kept) msg("Signed in for this hour only: Google did not allow staying signed in. Sign out, sign in again and allow every permission.", "error");
              setToken(x.data.access_token, x.data.expires_in); onSignedIn();
            }).catch(() => msg("Sign-in failed: no connection."));
          },
          error_callback: (e) => msg("Sign-in was closed or blocked: " + (e && e.type || "unknown")),
        });
      } else {
        tokenClient = google.accounts.oauth2.initTokenClient({
          client_id: C.CLIENT_ID, scope: C.SCOPES,
          callback: (r) => {
            if (r.error) { msg("Sign-in failed: " + r.error); return; }
            setToken(r.access_token, r.expires_in); onSignedIn();
          },
          error_callback: (e) => msg("Sign-in was closed or blocked: " + (e && e.type || "unknown")),
        });
      }
      if (!bad) {
        $("signin").disabled = false;
        $("signin").textContent = hint ? `Continue as ${hint}` : "Sign in with Google";
      }
    }, 150);
  }
  function signIn() {
    if (!tokenClient) return msg("Google sign-in is still loading, try again in a moment.");
    const hint = load(HINT_KEY);
    if (mode === "server") tokenClient.requestCode();          // first time: Google asks for consent and returns a refresh token
    else tokenClient.requestAccessToken(hint ? { prompt: "", login_hint: hint } : { prompt: "consent" });
  }
  async function signOut() {
    clearTimeout(renewTimer);
    if (mode === "server") await authCall("signout", "POST").catch(() => null);
    else if (token && window.google && google.accounts) google.accounts.oauth2.revoke(token, () => {});
    token = null; store(AUTH_KEY); store(HINT_KEY); location.reload();
  }
  function showSignedOut(reason) {
    token = null; clearTimeout(renewTimer); store(AUTH_KEY);
    $("app").hidden = true; $("tabs").hidden = true; $("signout").hidden = true; $("who").textContent = "";
    setBoot("signedout");
    if (reason) msg(reason);
  }
  // Renew when the tab comes back after sleep (timers do not run while a phone is locked)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && token && tokenExp - Date.now() < 6 * 60e3) {
      if (mode === "server") renew().then((ok) => { if (!ok) showSignedOut("Your session ended. Please sign in again."); });
      else if (tokenExp <= Date.now()) showSignedOut("Your hour is up. Tap Continue to keep going.");
    }
  });

  async function api(url, opts = {}) {
    if (!token) throw new Error("Please sign in");
    if (mode === "server" && tokenExp - Date.now() < 60e3) await renew();
    const go = () => fetch(url, Object.assign({}, opts, { headers: Object.assign({ Authorization: "Bearer " + token }, opts.headers || {}) }));
    let r = await go();
    if (r.status === 401 && mode === "server" && await renew()) r = await go();   // renew once, then retry
    if (r.status === 401) { showSignedOut(mode === "server" ? "Your session ended. Please sign in again." : "Your hour is up. Tap Continue to keep going."); throw new Error("Session expired"); }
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
  // The first date from today that has no row in the Content sheet.
  async function nextFreeDate() {
    const d = await api(`${SHEETS}/${C.CONTENT_SHEET_ID}/values/Content!A2:A500`);
    const used = new Set((d.values || []).map((r) => r[0]));
    const t = new Date(todayIST() + "T00:00:00Z");
    for (let i = 0; i < 90; i++) { const iso = new Date(t.getTime() + i * 864e5).toISOString().slice(0, 10); if (!used.has(iso)) return iso; }
    throw new Error("The Content sheet has no free day in the next 90 days.");
  }
  async function sendRequest() {
    const topic = $("reqTopic").value.trim();
    if (!topic) return msg("Write a topic first.");
    const kind = segValue("reqKind") || "short", notes = $("reqNotes").value.trim();
    $("reqSend").disabled = true;
    try {
      const date = await nextFreeDate();
      await api(`${SHEETS}/${C.CONTENT_SHEET_ID}/values/Content!A:C:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: [[date, topic, notes]] }) });
      await ensureFolder(date, folders.resource);
      const req = { kind, topic, notes, date, format: kind, status: "pending", created_at: new Date().toISOString() };
      await uploadNew(`req-${Date.now()}.json`, folders.requests, "application/json", new Blob([JSON.stringify(req, null, 2)]));
      $("reqTopic").value = ""; $("reqNotes").value = ""; $("reqSuggestDesc").textContent = "";
      show("plan");
      await openDay({ date, title: topic, body: notes, format: kind });
      msg(`Planned for ${fmtD(date)}. Add images and your voice below.`);
      if (await hasGeminiKey()) quickPrompts().catch((e) => msg(e.message, "error"));
    } finally { $("reqSend").disabled = false; }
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
      const row = el("li", "", "item");
      const left = el("div");
      left.className = "grow"; left.appendChild(el("div", r.topic, "title"));
      left.appendChild(el("div", `${r.kind === "long" ? "Long video" : "Short"}, requested ${fmtT(r.created_at)}${r.note ? ". " + r.note : ""}`, "sub"));
      row.appendChild(left);
      const cls = { done: "ok", failed: "bad", working: "warn" }[r.status] || "";
      row.appendChild(el("span", { pending: "Waiting", working: "In progress", done: "Done", failed: "Failed" }[r.status] || r.status, "chip " + cls));
      box.appendChild(row);
    });
  }
  let suggestions = [];
  async function loadSuggestions() {
    const data = (await readJsonByName("topic_suggestions.json", [])).data;
    suggestions = Array.isArray(data) ? data.slice(0, 5) : [];
    const sel = $("reqSuggest"); sel.length = 1;
    suggestions.forEach((x, i) => { const o = el("option", `${x.topic}${x.kind === "long" ? " (long)" : ""}`); o.value = String(i); sel.appendChild(o); });
    sel.options[0].textContent = suggestions.length ? "Pick an idea, or write your own" : "Ideas appear after Claude's first daily run";
  }
  function pickSuggestion() {
    const x = suggestions[Number($("reqSuggest").value)];
    if (!x) return;
    $("reqTopic").value = x.topic || ""; $("reqNotes").value = x.description || ""; $("reqSuggestDesc").textContent = x.description || "";
    $("reqKind").querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === (x.kind === "long" ? "long" : "short"))));
  }

  // What a day still needs: one image per image prompt in the brief, plus a voice (unless voice is Automatic)
  async function dayNeeds(folderId) {
    const files = await findInFolder("", folderId);
    const images = files.filter((f) => f.mimeType.startsWith("image/")).length;
    const voice = files.some((f) => f.mimeType.startsWith("audio/") || /\.(webm|m4a|mp3|wav)$/i.test(f.name));
    let wanted = 0, hasBrief = false;
    for (const fmt of ["short", "long"]) {
      const b = files.find((f) => f.name === `brief-${fmt}.json`) || files.find((f) => f.name === `brief-detail-${fmt}.json`) || files.find((f) => f.name === `brief-draft-${fmt}.json`);
      if (!b) continue;
      hasBrief = true;
      try { const j = JSON.parse(await (await fileBlob(b.id)).text()); wanted = Math.max(wanted, (j.image_prompts || []).length, (j.scenes || []).length); } catch (e) {}
    }
    let dayVoice = "", dayCfg = {}; const dj = files.find((f) => f.name === "day.json");
    if (dj) { try { dayCfg = JSON.parse(await (await fileBlob(dj.id)).text()); dayVoice = dayCfg.voice || ""; } catch (e) {} }
    const graphicsMode = visualsOf(dayCfg) === "graphics";
    const voiceMode = dayVoice === "record" || dayVoice === "auto" ? dayVoice : settings.voice;
    const missing = [];
    if (hasBrief && !graphicsMode && images < Math.max(wanted, 1)) missing.push(`${Math.max(wanted, 1) - images} more image${Math.max(wanted, 1) - images === 1 ? "" : "s"} (name them 01, 02, …)`);
    if (hasBrief && !voice && voiceMode !== "auto") missing.push("your voice recording");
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
      const row = el("li", "", "item");
      const left = el("div", "", "grow"); left.appendChild(el("div", r[1] || "Untitled", "title")); left.appendChild(el("div", `${fmtD(r[0])}: needs ${n.missing.join(" and ")}`, "sub"));
      const go = el("button", "Upload", "primary");
      go.onclick = guard(async () => { show("plan"); await openDay({ date: r[0], title: r[1] || r[0], body: r[2] || "" }); });
      row.appendChild(left); row.appendChild(go); box.appendChild(row);
    }
    $("needsCard").hidden = !box.children.length;
  }

  // ---------- production track: Idea -> Script -> Resources -> Render -> Publish
  const STAGES = ["Idea", "Script", "Assets", "Render", "Publish"];
  function track(stage, label) {
    const wrap = el("div");
    const ol = el("ol", "", "track"); ol.setAttribute("aria-label", `Stage ${stage + 1} of 5: ${STAGES[stage]}`);
    STAGES.forEach((_, i) => ol.appendChild(el("li", "", i < stage ? "done" : i === stage ? "now" : "")));
    wrap.appendChild(ol);
    const names = el("ol", "", "track-labels"); names.setAttribute("aria-hidden", "true");
    STAGES.forEach((n, i) => names.appendChild(el("li", n, i === stage ? "now" : i < stage ? "done" : "")));
    wrap.appendChild(names);
    const st = el("div", "", "stage"); st.appendChild(el("b", `Step ${stage + 1} of 5`)); st.appendChild(document.createTextNode(" · " + label));
    wrap.appendChild(st);
    return wrap;
  }
  async function loadPipeline() {
    const box = $("pipeline");
    const [d, q, reqFiles] = await Promise.all([
      api(`${SHEETS}/${C.CONTENT_SHEET_ID}/values/Content!A2:C500`).catch(() => ({ values: [] })),
      readJsonByName("queue.json", { items: {} }), findInFolder("", folders.requests)]);
    const queue = Object.values((q.data && q.data.items) || {});
    const today = todayIST();
    const rows = (d.values || []).filter((r) => r[0] >= today).sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(0, 6);
    const items = [];
    for (const r of rows) {
      const vids = queue.filter((v) => (v.name || "").startsWith(r[0]));
      let stage = 0, label = "Claude writes the script at its next check";
      const f = (await findInFolder(r[0], folders.resource, FOLDER_MIME))[0];
      if (f) {
        const n = await dayNeeds(f.id);
        if (n.hasBrief) { stage = 1; label = n.missing.length ? "Needs " + n.missing.join(" and ") : "All resources in; rendering at the next check"; if (!n.missing.length) stage = 3; }
        if (n.hasBrief && n.missing.length) stage = 2;
      }
      if (vids.length) {
        const v = vids[0]; stage = 4;
        label = v.state === "uploaded" ? "Uploaded, goes public at the set time" : "Ready to review and publish";
        if (v.state === "uploaded") stage = 5;
      }
      items.push({ date: r[0], title: r[1] || "Untitled", stage, label, row: r });
    }
    const pending = [];
    for (const f of reqFiles.slice(0, 5)) {
      try { const x = JSON.parse(await (await fileBlob(f.id)).text()); if (x.status === "pending") pending.push(x); } catch (e) {}
    }
    box.textContent = "";
    pending.forEach((x) => {
      const li = el("li"); li.appendChild(el("div", x.topic, "title")); li.appendChild(el("div", "Requested " + fmtT(x.created_at), "sub"));
      li.appendChild(track(0, "Waiting for Claude's next check")); box.appendChild(li);
    });
    items.forEach((it) => {
      const li = el("li"); const head = el("div", "", "item");
      const left = el("div", "", "grow"); left.appendChild(el("div", it.title, "title")); left.appendChild(el("div", it.date === today ? "Today" : fmtD(it.date), "sub"));
      head.appendChild(left);
      if (it.stage === 2) { const b = el("button", "Add resources", "primary"); b.onclick = guard(async () => { show("plan"); await openDay({ date: it.date, title: it.title }); }); head.appendChild(b); }
      if (it.stage === 4) { const b = el("button", "Review", "primary"); b.onclick = () => show("videos"); head.appendChild(b); }
      li.appendChild(head); li.appendChild(track(Math.min(it.stage, 4), it.label)); box.appendChild(li);
    });
    if (!box.children.length) empty(box, "Nothing in production. Start a video below or add a day in Plan.");
  }

  // ---------- Claude status (each run writes claude_status.json; silence means it could not run)
  async function loadClaudeStatus() {
    const s = (await readJsonByName("claude_status.json", null)).data;
    const b = $("claudeStatus"), t = $("claudeStatusText");
    const ist = new Date(Date.now() + 5.5 * 3600e3), hourIST = ist.getUTCHours(), dow = ist.getUTCDay();
    const active = hourIST >= (settings.run_from || 6) && hourIST < (settings.run_to || 22) && !(settings.run_weekdays_only && (dow === 0 || dow === 6));
    const when = `${settings.run_from || 6}:00 to ${settings.run_to || 22}:00${settings.run_weekdays_only ? " on weekdays" : ""}`;
    if (!s || !s.last_run_at) { b.className = "banner warn"; t.textContent = "Claude has not checked in yet. The first scheduled check runs within the hour."; b.hidden = false; return; }
    const mins = Math.round((Date.now() - new Date(s.last_run_at)) / 60e3);
    if (s.outcome === "limit") { b.className = "banner warn"; t.textContent = `Claude is out of usage${s.note ? ": " + s.note : ""}. Requests wait until it resets.`; }
    else if (active && mins > 130) { b.className = "banner warn"; t.textContent = `Claude has not run since ${fmtT(s.last_run_at)} (${ago(s.last_run_at)}). Its usage may be used up; requests wait until it resets.`; }
    else { b.className = "banner ok"; t.textContent = `Claude checked ${ago(s.last_run_at)}${s.note ? ": " + s.note : ""}. It works ${when} India time.`; }
    b.hidden = false;
  }

  // ---------- Gemini (through /api/gemini; the key stays on Vercel)
  async function gemini(task, input) {
    const r = await fetch("api/gemini", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ task, input: String(input || "").slice(0, task === "brief" ? 12000 : 4000), root: C.ROOT_FOLDER_ID }) });
    let j = {}; try { j = await r.json(); } catch (e) {}
    if (!r.ok) throw new Error(j.error || `Gemini is unavailable (${r.status})`);
    return j.text || "";
  }
  async function askGemini() {
    const input = $("askInput").value.trim(), task = segValue("askTask") || "ask";
    if (!input && task === "ask") return msg("Type a question first.");
    $("askSend").disabled = true; $("askSend").textContent = "Thinking…";
    try { const text = await gemini(task, input); const out = $("askOut"); out.textContent = text; out.hidden = false; }
    finally { $("askSend").disabled = false; $("askSend").textContent = "Ask"; }
  }

  // ---------- owner rules (Drive owner_rules.md, read by every Claude run)
  async function loadRules() {
    const f = (await findInFolder("owner_rules.md", C.ROOT_FOLDER_ID))[0];
    $("rulesText").value = f ? await (await fileBlob(f.id)).text() : "";
  }
  async function saveRules() {
    const text = $("rulesText").value;
    const f = (await findInFolder("owner_rules.md", C.ROOT_FOLDER_ID))[0];
    if (f) await api(`${UPLOAD}/files/${f.id}?uploadType=media`, { method: "PATCH", headers: { "Content-Type": "text/markdown" }, body: text });
    else await uploadNew("owner_rules.md", C.ROOT_FOLDER_ID, "text/markdown", new Blob([text], { type: "text/markdown" }));
    msg("Rules saved. Claude follows them from its next run.");
  }

  async function loadHome() {
    loadClaudeStatus().catch(() => {});
    loadPipeline().catch((e) => msg(e.message, "error"));
    loadRequests().catch((e) => msg(e.message, "error"));
    loadSuggestions().catch(() => {});
    loadNeeds().catch(() => {});
    const n = await readJsonByName("notifications.json", []);
    const nb = $("notes"); const notes = (n.data || []).slice(-8).reverse();
    if (!notes.length) empty(nb, "Nothing new."); else { nb.textContent = ""; notes.forEach((x) => { const d = el("li"); d.appendChild(el("div", x.text)); d.appendChild(el("div", fmtT(x.at), "sub")); nb.appendChild(d); }); }
    const l = await readJsonByName("learnings.json", []);
    const lb = $("learn"); const items = Array.isArray(l.data) ? l.data.slice(-6).reverse() : [];
    if (!items.length) empty(lb, "Rate a video under Videos; each note shapes the next one."); else { lb.textContent = ""; items.forEach((x) => { const d = el("li"); d.appendChild(el("div", x.change || x.text)); d.appendChild(el("div", (x.video ? x.video + ", " : "") + fmtT(x.at), "sub")); d.appendChild(el("span", x.applied ? "Applied to a video" : "Will apply to your next video", x.applied ? "chip ok" : "chip")); lb.appendChild(d); }); }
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
      const row = el("li", "", "item");
      const left = el("div"); left.style.flex = "1"; left.style.cursor = "pointer";
      left.className = "grow"; left.appendChild(el("div", r.title || "Untitled", "title"));
      left.appendChild(el("div", r.date === today ? "Today" : (r.date < today ? "Done, " : "") + fmtD(r.date), "sub"));
      left.onclick = guard(() => openDay(r));
      const edit = el("button", "Edit", "quiet"); edit.onclick = () => editRow(r);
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
  let dayMeta = { title: "", body: "", format: "short" };
  async function openDay(r) {
    dayDate = r.date; dayFolder = await ensureFolder(r.date, folders.resource);
    dayMeta = { title: r.title || "", body: r.body || "", format: r.format || settings.default_format || "short" };
    $("dayPanel").hidden = false; $("dayTitle").textContent = `${r.title}, ${fmtD(r.date)}`; $("dayName").textContent = r.date;
    await Promise.all([loadDayFiles(), loadBrief(), loadDayVoice(), loadDayVisuals()]);
    await renderDayNeeds();
    $("dayPanel").scrollIntoView({ behavior: "smooth" });
  }
  async function renderDayNeeds() {
    const n = await dayNeeds(dayFolder), box = $("dayNeeds"); box.textContent = "";
    if (!n.hasBrief) return;
    box.appendChild(el("div", n.missing.length ? "Still needed: " + n.missing.join(" and ") + "." : "All resources are in. Claude builds the video at its next run.", n.missing.length ? "need" : "chip ok"));
  }
  async function loadDayFiles() {
    const files = (await findInFolder("", dayFolder)).filter((f) => !f.name.startsWith("brief") && !f.name.endsWith(".json"));   // internal files are not resources
    const box = $("dayFiles");
    if (!files.length) return empty(box, "No resources yet. Upload images and record or upload the voice.");
    box.textContent = "";
    files.forEach((f) => {
      const kind = f.mimeType.startsWith("image/") ? "Image" : f.mimeType.startsWith("audio/") || f.name.endsWith(".webm") ? "Voice" : f.mimeType.startsWith("video/") ? "Clip" : "File";
      const row = el("li", "", "item"); row.appendChild(el("span", f.name)); row.appendChild(el("span", kind, "chip")); box.appendChild(row);
    });
  }
  // Long prompts start clamped to 4 lines; "Show all" expands them. Copy always copies the full text.
  function clampPre(text) { const p = el("pre", text, "clamp"); return p; }
  function promptActions(copyBtn, pre) {
    const row = el("div", "", "actions prompt-actions"); row.appendChild(copyBtn);
    const more = el("button", "Show all", "quiet"); more.setAttribute("aria-expanded", "false");
    more.onclick = () => { const open = pre.classList.toggle("clamp") === false; more.textContent = open ? "Show less" : "Show all"; more.setAttribute("aria-expanded", String(open)); };
    row.appendChild(more); return row;
  }
  function copyBlock(title, lines) {
    const wrap = el("div", null, "copyblock");
    wrap.appendChild(el("div", title, "label"));
    (lines || []).forEach((t) => {
      const row = el("div", "", "copyrow");
      const p = el("pre", t);
      const b = el("button", "Copy", "quiet"); b.setAttribute("aria-label", "Copy: " + t.slice(0, 40));
      b.onclick = () => navigator.clipboard.writeText(t).then(() => msg("Copied"), () => msg("Copy didn't work; select the text instead"));
      row.appendChild(p); row.appendChild(b); wrap.appendChild(row);
    });
    return wrap;
  }
  // Image sizes: mirror studio/content/creative.py SIZES. A wrong shape is cropped when the video is built.
  const SIZES = { short: { image: [1080, 1920], thumbnail: [1080, 1920] }, long: { image: [1920, 1080], thumbnail: [1280, 720] } };
  const sizePhrase = (fmt, kind) => { const [w, h] = (SIZES[fmt] || SIZES.short)[kind || "image"]; return `${h > w ? "Vertical 9:16" : "Widescreen 16:9"}, ${w} by ${h} pixels.`; };
  const withSize = (p, fmt, kind) => (/\b(9:16|16:9)\b/.test(p) ? p : `${p.replace(/[.\s]+$/, "")}. ${sizePhrase(fmt, kind)}`);
  async function shapeWarning(file, fmt) {
    if (!file.type.startsWith("image/") || !window.createImageBitmap) return "";
    try {
      const bmp = await createImageBitmap(file), w = bmp.width, h = bmp.height; bmp.close();
      const [tw, th] = SIZES[fmt].image, want = tw / th;
      if (Math.abs(w / h - want) / want > 0.05) return `${file.name} is ${w} by ${h}. It will be cropped to ${tw} by ${th}.`;
    } catch (e) { /* not a readable image: the build reports it */ }
    return "";
  }
  const MOTION_LABEL = { zoom_in: "slow zoom in", zoom_out: "slow zoom out", pan_left: "pan left", pan_right: "pan right" };
  const isHex = (v) => /^#[0-9a-f]{6}$/i.test(String(v));
  async function readBrief(fmt) {
    // a researched brief first, then a Gemini detailed rewrite, then the quick draft; prefer one that has a visual plan
    const found = [];
    for (const [name, kind] of [[`brief-${fmt}.json`, "claude"], [`brief-detail-${fmt}.json`, "detail"], [`brief-draft-${fmt}.json`, "draft"]]) {
      const b = (await readJsonByName(name, null, dayFolder)).data; if (b) found.push({ b, kind, name });
    }
    return found.find((x) => x.b.visual_plan) || found[0] || null;
  }
  // Owner edits: spoken script, scene prompts, titles and hooks. Saved back to the same brief file and flagged so Claude does not replace them.
  function buildEditor(host, b, fmt, fileName) {
    const lines = (t) => String(t).split("\n").map((x) => x.trim()).filter(Boolean);
    const field = (label, value, rows) => {
      const w = el("label", label, "sub"); w.style.display = "block"; w.style.marginTop = "12px";
      const t = document.createElement("textarea"); t.value = value || ""; t.rows = rows || 3; t.style.cssText = "width:100%;display:block;margin-top:4px;font:inherit";
      w.appendChild(t); host.appendChild(w); return t;
    };
    const seo = b.seo || {}, scenes = Array.isArray(b.scenes) ? b.scenes : [];
    const titles = field("Title options (one per line)", (seo.title_options || []).join("\n"), 3);
    const hooks = field("Hooks (one per line)", (b.hooks || []).join("\n"), 3);
    const script = scenes.length ? null : field("Script", Array.isArray(b.narration) ? b.narration.join("\n\n") : b.narration || "", 8);
    const sc = scenes.map((s, i) => ({ say: field(`Scene ${i + 1}: spoken line`, s.narration, 2), prompt: field(`Scene ${i + 1}: image prompt`, s.prompt, 6), avoid: field(`Scene ${i + 1}: avoid`, s.avoid, 1) }));
    const th = b.thumbnail || {};
    const thP = b.thumbnail && b.thumbnail.prompt ? field("Thumbnail prompt", th.prompt, 6) : null;
    const thW = thP ? field("Thumbnail title words (1 to 3)", th.title_words, 1) : null;
    const save = el("button", "Save my edits", "primary"); save.style.marginTop = "14px";
    save.onclick = guard(async () => {
      const out = JSON.parse(JSON.stringify(b));
      out.seo = Object.assign({}, out.seo, { title_options: lines(titles.value) }); out.hooks = lines(hooks.value);
      if (script) out.narration = script.value.trim();
      if (scenes.length) {
        out.scenes = scenes.map((s, i) => Object.assign({}, s, { narration: sc[i].say.value.trim(), prompt: sc[i].prompt.value.trim(), avoid: sc[i].avoid.value.trim() }));
        out.narration = out.scenes.map((s) => s.narration).filter(Boolean).join("\n\n");
        out.image_prompts = out.scenes.map((s) => withSize(s.prompt, fmt, "image"));
      }
      if (thP) { out.thumbnail = Object.assign({}, th, { prompt: thP.value.trim(), title_words: thW.value.trim() }); out.thumbnail_prompts = [withSize(out.thumbnail.prompt, fmt, "thumbnail")]; }
      out.owner_edited = true;
      let note = "";
      if (out.visual_plan && window.StudioBrief) { try { const pr = window.StudioBrief.check(out, out.style || STYLE); if (pr.length) note = ` (check: ${pr[0]})`; } catch (e) { /* the check is advice only */ } }
      await writeJsonByName(`brief-${fmt}.json`, out, dayFolder);   // the build reads this file
      msg("Saved your edits" + note); await loadBrief();
    });
    host.appendChild(save);
  }
  // The voice script: one box with everything that is spoken. Saved to brief-<fmt>.json, which the build and the automatic voice read.
  function voiceScriptCard(b, fmt) {
    const scenes = Array.isArray(b.scenes) ? b.scenes : [];
    const text = scenes.length ? scenes.map((s) => String(s.narration || "").trim()).join("\n\n") : (Array.isArray(b.narration) ? b.narration.join("\n\n") : String(b.narration || ""));
    const card = el("div", "", "voicebox");
    card.appendChild(el("div", `Voice script (${fmt === "short" ? "Short" : "Long video"})`, "label"));
    card.appendChild(el("div", "This is what is spoken. Read it when you record, or Automatic voice says exactly this. Edit it, then save.", "sub"));
    const t = document.createElement("textarea"); t.value = text; t.rows = Math.min(16, Math.max(6, text.split("\n").length + 2)); t.style.cssText = "display:block;margin-top:8px"; t.setAttribute("aria-label", "Voice script");
    const est = el("div", "", "field-note"), cap = Number(settings.short_max_s || 60);
    const upd = () => { const w = t.value.split(/\s+/).filter(Boolean).length, sec = Math.round(w / 2.4);
      est.textContent = `${w} words, about ${sec} seconds.` + (fmt === "short" ? (sec > cap ? ` Too long: a Short is limited to ${cap} s (about ${Math.floor(cap * 2.4)} words). Cut ${w - Math.floor(cap * 2.4)} words.` : ` Limit ${cap} s.`) : "");
      est.style.color = fmt === "short" && sec > cap ? "var(--bad)" : ""; };
    t.addEventListener("input", upd); upd();
    const save = el("button", "Save voice script"); save.style.marginTop = "8px";
    save.onclick = guard(async () => {
      const full = t.value.trim(); if (!full) throw new Error("The script is empty");
      const out = JSON.parse(JSON.stringify(b)), parts = full.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
      out.narration = full;
      if (scenes.length && parts.length === scenes.length) out.scenes = scenes.map((s, i) => Object.assign({}, s, { narration: parts[i] }));
      out.owner_edited = true;
      await writeJsonByName(`brief-${fmt}.json`, out, dayFolder);
      msg(scenes.length && parts.length !== scenes.length ? "Saved. The script has a different number of paragraphs than scenes, so scene lines were left as they were." : "Voice script saved"); await loadBrief();
    });
    card.appendChild(t); card.appendChild(est); card.appendChild(save); return card;
  }
  function appendMore(box, b, seo, strs) {
    const more = el("details", "", "more"); more.open = true; more.appendChild(el("summary", "Titles, hooks and script"));
    const inner = el("div");
    [["Title options", seo.title_options], ["Hooks", b.hooks], ["Script (read this when recording)", Array.isArray(b.narration) ? b.narration.join("\n\n") : b.narration]].forEach(([title, v]) => { const l = strs(v); if (l.length) inner.appendChild(copyBlock(title, l)); });
    more.appendChild(inner); box.appendChild(more);
  }
  async function loadBrief() {
    const box = $("dayBrief"); box.textContent = ""; const vs = $("voiceScript"); if (vs) vs.textContent = "";
    const files = await findInFolder("", dayFolder);
    const have = (n) => files.some((f) => new RegExp("^" + String(n).padStart(2, "0") + "\\.").test(f.name) && f.mimeType.startsWith("image/"));
    const strs = (v) => (Array.isArray(v) ? v.map((x) => String(x)).filter((x) => x.trim()) : typeof v === "string" && v.trim() ? [v.trim()] : []);
    let any = false;
    for (const fmt of ["short", "long"]) {
      const got = await readBrief(fmt); if (!got) continue; any = true;
      const { b, kind, name: briefName } = got, seo = b.seo || {}, vp = b.visual_plan;
      if (vs) vs.appendChild(voiceScriptCard(b, fmt));
      const h = el("h3", (fmt === "short" ? "Short" : "Long video") + (b.style ? `, ${String(b.style).replace(/_/g, " ")} style` : "")); h.style.marginTop = "18px"; box.appendChild(h);
      const editBtn = el("button", "Edit script and prompts", "quiet"); editBtn.style.marginBottom = "8px";
      const editBox = el("div"); editBox.hidden = true;
      editBtn.onclick = () => { editBox.hidden = !editBox.hidden; if (!editBox.hidden && !editBox.firstChild) buildEditor(editBox, b, fmt, briefName); };
      box.appendChild(editBtn); box.appendChild(editBox);
      if (b.owner_edited) box.appendChild(el("p", "You edited this. Claude will not overwrite your edits.", "field-note"));
      if (kind === "draft") box.appendChild(el("p", "Quick draft from Gemini. Claude replaces it with a researched version at its next run.", "field-note"));
      if (b.visual_mode === "graphics" || (Array.isArray(b.scenes) && b.scenes.some((x) => x.graphic) && !vp)) {
        box.appendChild(el("p", "Motion graphics: Claude draws each scene from the script, so there are no pictures to make. Switch to My pictures above if you want to use your own.", "field-note"));
        (b.scenes || []).forEach((sc, i) => {
          const card = el("div", "", "scenecard"); card.appendChild(el("div", `Scene ${i + 1} of ${b.scenes.length}: ${sc.on_screen_text || ""}`, "title"));
          if (sc.narration) card.appendChild(el("div", `Spoken: ${sc.narration}`, "sub"));
          if (sc.graphic) card.appendChild(el("div", `Graphic: ${String(sc.graphic.type).replace(/_/g, " ")}`, "sub"));
          box.appendChild(card);
        });
        appendMore(box, b, seo, strs); continue;
      }
      const [iw, ih] = SIZES[fmt].image, [tw, th] = SIZES[fmt].thumbnail;
      box.appendChild(el("div", `Make every scene image ${iw} by ${ih} pixels (${ih > iw ? "vertical 9:16" : "widescreen 16:9"}). A different shape gets cropped.`, "banner info"));
      if (vp) {
        const plan = el("div", "", "scenecard");
        plan.appendChild(el("div", "The plan for this video", "title"));
        if (vp.concept) plan.appendChild(el("div", String(vp.concept)));
        const sw2 = el("div", "", "swatches");
        (Array.isArray(vp.palette) ? vp.palette : []).filter((c) => c && isHex(c.hex)).forEach((c) => { const s = el("span", `${c.name} ${c.hex}`, "swatch"); const i = el("i"); i.style.background = c.hex; s.prepend(i); sw2.appendChild(s); });
        plan.appendChild(sw2);
        if (vp.style_anchor) plan.appendChild(el("div", "Look: " + vp.style_anchor, "sub"));
        if (vp.composition) plan.appendChild(el("div", "Composition: " + vp.composition, "sub"));
        const cards = Array.isArray(b.scenes) ? b.scenes : [];
        if (cards.length) plan.appendChild(el("div", "Camera: " + cards.map((sc, i) => `${i + 1} ${MOTION_LABEL[sc.motion] || "slow zoom"}`).join(", "), "sub"));
        box.appendChild(plan);
        box.appendChild(el("p", "Tip: make scene 1 first. In Nano Banana, attach it as the reference image for the other scenes and write \"same style and characters as the reference\". That keeps every scene looking like one video.", "field-note"));
        const copyAll = el("button", "Copy all scene prompts", "quiet");
        copyAll.onclick = () => navigator.clipboard.writeText(cards.map((sc, i) => `Scene ${i + 1}\n${withSize(String(sc.prompt || ""), fmt, "image")}\nAvoid: ${sc.avoid || ""}`).join("\n\n")).then(() => msg("Copied all prompts"), () => msg("Copy didn't work"));
        box.appendChild(copyAll);
        cards.forEach((sc, i) => {
          const n = i + 1, card = el("div", "", "scenecard"), head = el("div", "", "item");
          head.appendChild(el("div", `Scene ${n} of ${cards.length}`, "title"));
          head.appendChild(have(n) ? el("span", `${String(n).padStart(2, "0")} uploaded`, "chip ok") : el("span", `Upload as ${String(n).padStart(2, "0")}`, "chip"));
          card.appendChild(head);
          if (sc.narration) card.appendChild(el("div", `Spoken: ${sc.narration}`, "sub"));
          if (sc.shot) card.appendChild(el("div", `Shot: ${sc.shot}`, "sub"));
          card.appendChild(el("div", `Camera: ${MOTION_LABEL[sc.motion] || "slow zoom"}`, "sub"));
          const text = `${withSize(String(sc.prompt || ""), fmt, "image")}\n\nAvoid: ${sc.avoid || "text, watermarks, extra limbs, logos"}`;
          const pre = clampPre(text); card.appendChild(pre);
          const cb = el("button", "Copy prompt", "quiet"); cb.setAttribute("aria-label", `Copy the prompt for scene ${n}`);
          cb.onclick = () => navigator.clipboard.writeText(text).then(() => msg("Copied"), () => msg("Copy didn't work; select the text instead"));
          card.appendChild(promptActions(cb, pre)); box.appendChild(card);
        });
        const thumb = b.thumbnail && b.thumbnail.prompt ? b.thumbnail : (Array.isArray(b.thumbnail_prompts) && b.thumbnail_prompts[0] ? { prompt: b.thumbnail_prompts[0] } : null);
        if (thumb) {
          const card = el("div", "", "scenecard");
          card.appendChild(el("div", "Thumbnail (picture only)", "title"));
          if (thumb.why) card.appendChild(el("div", thumb.why, "sub"));
          const ttext = `${withSize(String(thumb.prompt), fmt, "thumbnail")}\n\nNo text, no watermark.`;
          const tpre = clampPre(ttext); card.appendChild(tpre);
          card.appendChild(el("div", `Make it ${tw} by ${th} pixels. ${thumb.title_words ? `The app adds "${thumb.title_words}" on top when you set the thumbnail in Videos.` : "Add the title words in Videos."}`, "sub"));
          const cb = el("button", "Copy prompt", "quiet"); cb.onclick = () => navigator.clipboard.writeText(ttext).then(() => msg("Copied"), () => msg("Copy didn't work"));
          card.appendChild(promptActions(cb, tpre)); box.appendChild(card);
        }
      } else {
        // an older brief: one-line prompts. Offer a detailed, planned rewrite.
        const addList = (title, v, k) => { const l = strs(v).map((x) => (k ? withSize(x, fmt, k) : x)); if (l.length) box.appendChild(copyBlock(title, l)); };
        addList("Scene image prompts (name your files 01, 02, … in this order)", b.image_prompts, "image");
        addList("Thumbnail prompt", (b.thumbnail_prompts || []).slice(0, 1), "thumbnail");
        const btn = el("button", "Make prompts detailed"); btn.onclick = guard(() => detailPrompts(fmt, b)); btn.style.marginTop = "12px";
        box.appendChild(el("p", "These are short prompts. Gemini can plan the video's look and write a detailed prompt for every scene.", "field-note")); box.appendChild(btn);
      }
      appendMore(box, b, seo, strs);
    }
    if (!any) {
      box.appendChild(el("div", "Claude writes the researched plan and image prompts at its next hourly check. Want prompts right now?", "empty"));
      const b = el("button", "Get image prompts now", "primary"); b.id = "quickPromptsBtn";
      b.onclick = guard(quickPrompts); box.appendChild(b);
    }
  }
  async function hasGeminiKey() { return (await findInFolder("gemini_key.json", C.ROOT_FOLDER_ID)).length > 0; }
  // Gemini plans the video and writes one detailed card per scene. The result must pass the same gates as Claude's brief
  // (one automatic retry that names the problems); only a brief that passes is saved.
  async function generateBrief(fmt, source) {
    const STYLE = "flat_vector_editorial";
    let problems = [], j = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const input = JSON.stringify(Object.assign({ topic: dayMeta.title, notes: dayMeta.body, format: fmt }, source || {}, problems.length ? { problems } : {}));
      const raw = await gemini("brief", input);
      try { j = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch (e) { problems = ["the reply was not valid JSON"]; continue; }
      j.format = fmt;
      problems = window.StudioBrief.check(j, STYLE);
      if (!problems.length) break;
    }
    if (problems.length) throw new Error("Gemini's plan didn't pass the quality checks (" + problems.slice(0, 2).join("; ") + "). Try again, or wait for Claude's version.");
    const seo = { title_options: (j.title_options || []).map(String).slice(0, 3) };
    const out = window.StudioBrief.finalize(Object.assign({}, j, { seo, hooks: (j.hooks || []).map(String).slice(0, 3), style: STYLE }));
    return out;
  }
  async function quickPrompts() {
    if (!dayFolder) return msg("Open a day first.");
    if (!(await hasGeminiKey())) return msg("Save your Gemini key in Settings to get prompts now. Claude's version still arrives at its next run.");
    const b = $("quickPromptsBtn"); if (b) { b.disabled = true; b.textContent = "Planning your video…"; }
    try {
      const fmt = dayMeta.format || "short", out = await generateBrief(fmt, null);
      out.draft = true;
      await writeJsonByName(`brief-draft-${fmt}.json`, out, dayFolder);
      await loadBrief(); await renderDayNeeds(); msg("Your plan and prompts are ready. Make your images, then upload them below.");
    } finally { const b2 = $("quickPromptsBtn"); if (b2) { b2.disabled = false; b2.textContent = "Get image prompts now"; } }
  }
  async function detailPrompts(fmt, old) {
    if (!(await hasGeminiKey())) return msg("Save your Gemini key in Settings to make prompts detailed.");
    msg("Planning the video and writing detailed prompts…");
    const src = { storyboard: old.storyboard || [], narration: Array.isArray(old.narration) ? old.narration.join(" ") : old.narration || "",
      short_prompts: old.image_prompts || [] };
    const out = await generateBrief(fmt, src);
    out.seo = Object.assign({}, old.seo || {}, { title_options: (old.seo && old.seo.title_options) || out.seo.title_options });
    out.hooks = old.hooks || out.hooks; if (old.narration) out.narration = old.narration;
    await writeJsonByName(`brief-detail-${fmt}.json`, out, dayFolder);
    await loadBrief(); await renderDayNeeds(); msg("Detailed prompts ready.");
  }
  async function uploadDayFiles(files) {
    if (!dayFolder) return;
    const warns = [];
    for (const f of files) {
      msg(`Uploading ${f.name}…`);
      await uploadNew(f.name, dayFolder, f.type || "application/octet-stream", f);
      const w = await shapeWarning(f, dayMeta.format || "short"); if (w) warns.push(w);
    }
    $("dayUpload").value = "";
    loadBrief().catch(() => {});
    if (warns.length) { const sh = $("dayShape"); sh.textContent = warns.join(" "); sh.hidden = false; } else $("dayShape").hidden = true;
    msg(warns.length ? "Uploaded, but check the image size." : "Uploaded to your Drive"); await loadDayFiles(); await renderDayNeeds();
  }
  // Voice for THIS video: stored in resource/<date>/day.json; beats the global Settings choice.
  // Visuals: motion graphics drawn from the script (no pictures needed) or the owner's pictures. Saved in day.json like the voice.
  const visualsOf = (d) => (d && (d.visuals === "graphics" || d.visuals === "images") ? d.visuals : (settings.visual_mode === "images" ? "images" : "graphics"));
  function applyDayVisuals(mode) {
    $("dayVisuals").querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === mode)));
    $("dayVisualsNote").textContent = mode === "graphics" ? "Claude draws animated graphics from the script. You don't need to make or upload any pictures." : "Make a picture for each scene from the prompts below and upload them as 01, 02, …";
    $("dayUploadWrap").querySelector("label").textContent = mode === "graphics" ? "Add a voice file or a clip (pictures are optional)" : "Add images, voice or clips";
  }
  async function loadDayVisuals() { applyDayVisuals(visualsOf((await readJsonByName("day.json", {}, dayFolder)).data)); }
  async function setDayVisuals(mode) {
    const d = (await readJsonByName("day.json", {}, dayFolder)).data || {};
    await writeJsonByName("day.json", Object.assign({}, d, { visuals: mode }), dayFolder);
    applyDayVisuals(mode); await renderDayNeeds(); await loadBrief();
    msg(mode === "graphics" ? "This video will use motion graphics." : "This video will use your pictures.");
  }
  async function loadDayVoice() {
    const d = (await readJsonByName("day.json", {}, dayFolder)).data || {};
    const mode = d.voice === "record" || d.voice === "auto" ? d.voice : (settings.voice === "auto" ? "auto" : "record");
    applyDayVoice(mode);
  }
  function applyDayVoice(mode) {
    $("dayVoice").querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === mode)));
    $("recBlock").hidden = mode === "auto";
    $("dayVoiceNote").textContent = mode === "auto" ? "Claude will make the voice from the script. You don't need to record anything." : "Record your voice below or upload a voice file.";
  }
  async function setDayVoice(mode) {
    const d = (await readJsonByName("day.json", {}, dayFolder)).data || {};
    await writeJsonByName("day.json", Object.assign({}, d, { voice: mode }), dayFolder);
    applyDayVoice(mode); await renderDayNeeds();
    msg(mode === "auto" ? "This video will use the automatic voice." : "This video will use your recording.");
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
    const p = $("player"); if (p.dataset.blob) { URL.revokeObjectURL(p.dataset.blob); delete p.dataset.blob; }
    p.removeAttribute("src"); $("playerCard").scrollIntoView({ behavior: "smooth" });
    const note = (t) => { $("playerNote").textContent = t; };
    $("playerDrive").href = `https://drive.google.com/file/d/${encodeURIComponent(item.video_id)}/view`;
    note("Loading the video…"); p.onplaying = () => note(""); p.onloadeddata = () => note("");
    const sw = "serviceWorker" in navigator ? navigator.serviceWorker.controller : null;
    if (sw) {                                   // stream: playback starts at once and seeking works
      sw.postMessage({ type: "token", token });        // (also re-sent on every renewal by setToken)
      p.src = `drive-stream/${encodeURIComponent(item.video_id)}`; p.load();
      p.onerror = () => { p.onerror = null; note("Streaming did not work. Downloading the whole video instead…"); downloadPlayer(item, p).catch((e) => note(`${e.message} You can still watch it in Drive with the link below.`)); };
      return;
    }
    await downloadPlayer(item, p).catch((e) => note(`${e.message} You can still watch it in Drive with the link below.`));
  }
  async function downloadPlayer(item, p) {
    const r = await fetch(`${DRIVE}/files/${item.video_id}?alt=media`, { headers: { Authorization: "Bearer " + token } });
    if (!r.ok) throw new Error(r.status === 401 ? "Your sign-in expired. Sign in again to watch." : `Could not load the video (${r.status}).`);
    const total = Number(r.headers.get("Content-Length") || 0), chunks = []; let got = 0;
    const reader = r.body && r.body.getReader ? r.body.getReader() : null;
    if (!reader) chunks.push(await r.blob());
    else for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length; if (total) $("playerNote").textContent = `Downloading the video… ${Math.round(100 * got / total)}%`; }
    const url = URL.createObjectURL(new Blob(chunks, { type: "video/mp4" }));    // Drive can label it octet-stream, which will not play
    p.dataset.blob = url; p.src = url; p.load(); $("playerNote").textContent = "";
  }
  async function saveFeedback() {
    if (!playing) return msg("Open a video first.");
    const text = $("fText").value.trim(), rating = segValue("fRating");
    if (!text && !rating) return msg("Pick a rating or write a note.");
    const rec = { video: playing.title || playing.name, video_id: playing.video_id, rating, text, at: new Date().toISOString() };
    await uploadNew(`feedback-${Date.now()}.json`, folders.feedback, "application/json", new Blob([JSON.stringify(rec, null, 2)]));
    const change = text || ({ "5": "Keep this style", "3": "It's fine", "1": "Change the style" }[rating] || "");
    const l = await readJsonByName("learnings.json", []);
    const list = Array.isArray(l.data) ? l.data : [];
    list.push({ video: rec.video, video_id: rec.video_id, rating: rating ? Number(rating) : null, change, at: rec.at, applied: false });
    await writeJsonByName("learnings.json", list.slice(-100));
    $("fText").value = ""; $("fRating").querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", "false"));
    msg("Thanks. It shows on Home now, and Claude uses it for the next video.");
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
  // ---------- Insights: every video on the channel, with the numbers behind each finding
  const isoSecs = (d) => { const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(d || ""); return m ? (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) : null; };
  async function fetchChannelVideos() {
    const ch = ((await api(`${YT}/channels?part=contentDetails&mine=true`)).items || [])[0];
    if (!ch) return [];
    const up = ch.contentDetails.relatedPlaylists.uploads, ids = [];
    let tok = "";
    for (let page = 0; page < 4; page++) {            // up to 200 uploads
      const r = await api(`${YT}/playlistItems?part=contentDetails&playlistId=${up}&maxResults=50${tok ? "&pageToken=" + tok : ""}`);
      (r.items || []).forEach((i) => ids.push(i.contentDetails.videoId));
      tok = r.nextPageToken || ""; if (!tok) break;
    }
    const vids = [];
    for (let i = 0; i < ids.length; i += 50) {
      const r = await api(`${YT}/videos?part=snippet,statistics,contentDetails&id=${ids.slice(i, i + 50).join(",")}`);
      (r.items || []).forEach((v) => vids.push({ id: v.id, title: v.snippet.title, published: v.snippet.publishedAt, duration_s: isoSecs(v.contentDetails.duration),
        views: v.statistics.viewCount == null ? null : Number(v.statistics.viewCount), likes: v.statistics.likeCount == null ? null : Number(v.statistics.likeCount),
        comments: v.statistics.commentCount == null ? null : Number(v.statistics.commentCount), minutes_watched: null, avg_view_pct: null }));
    }
    try {   // per-video retention and watch time, last 90 days; a video with no data stays unknown
      const end = new Date(Date.now() - 864e5).toISOString().slice(0, 10), start = new Date(Date.now() - 91 * 864e5).toISOString().slice(0, 10);
      const a = await api(`${ANALYTICS}?ids=channel==MINE&startDate=${start}&endDate=${end}&metrics=views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage&dimensions=video&sort=-views&maxResults=200`);
      const col = {}; (a.columnHeaders || []).forEach((h, i) => (col[h.name] = i));
      const by = {}; vids.forEach((v) => (by[v.id] = v));
      (a.rows || []).forEach((r) => { const v = by[r[col.video]]; if (v) { v.minutes_watched = r[col.estimatedMinutesWatched]; v.avg_view_pct = r[col.averageViewPercentage]; } });
    } catch (e) { /* analytics unavailable: leave retention unknown */ }
    return vids;
  }
  let insightVideos = [], insightSort = "views";
  let videoListAll = false;
  function renderVideoList() {
    const box = $("videoTable"); box.textContent = "";
    if (!insightVideos.length) return empty(box, "No videos found on this channel.");
    const sorted = insightVideos.slice().sort((a, b) => insightSort === "new" ? new Date(b.published) - new Date(a.published)
      : insightSort === "pct" ? ((b.avg_view_pct ?? -1) - (a.avg_view_pct ?? -1)) : ((b.views ?? -1) - (a.views ?? -1)));
    const limit = videoListAll ? 60 : 10;
    sorted.slice(0, limit).forEach((v) => {
      const li = el("li", "", "item"); const left = el("div", "", "grow");
      left.appendChild(el("div", v.title, "title"));
      const fmtName = window.StudioInsights.formatOf(v) === "short" ? "Short" : "Long video";
      left.appendChild(el("div", `${fmtName}, ${fmtD(v.published.slice(0, 10))}${v.avg_view_pct != null ? ", " + Math.round(v.avg_view_pct) + "% watched" : ""}`, "sub"));
      const n = el("div", fmtN(v.views), "title"); li.appendChild(left); li.appendChild(n); box.appendChild(li);
    });
    if (sorted.length > limit && !videoListAll) {
      const li = el("li", null, "showall"); const b = el("button", `Show all ${Math.min(sorted.length, 60)} videos`, "quiet");
      b.onclick = () => { videoListAll = true; renderVideoList(); }; li.appendChild(b); box.appendChild(li);
    } else if (videoListAll && sorted.length > 10) {
      const li = el("li", null, "showall"); const b = el("button", "Show fewer", "quiet");
      b.onclick = () => { videoListAll = false; renderVideoList(); $("videoTable").scrollIntoView({ block: "start" }); }; li.appendChild(b); box.appendChild(li);
      if (sorted.length > 60) box.appendChild(el("li", `Showing 60 of ${sorted.length} videos.`, "empty"));
    }
  }
  function renderInsights(videos, generatedAt) {
    insightVideos = videos;
    const sum = window.StudioInsights.summarize(videos, Date.now()), notes = window.StudioInsights.findings(sum);
    const box = $("insightFindings"); box.textContent = "";
    notes.forEach((t) => {                                   // numbers carry the finding: show them in bold
      const li = el("li");
      String(t).split(/(\d[\d,.]*%?)/).forEach((part, i) => li.appendChild(i % 2 ? el("b", part) : document.createTextNode(part)));
      box.appendChild(li);
    });
    $("insightMeta").textContent = `${videos.length} videos read from YouTube. ${sum.compared} are old enough to compare.`;
    renderVideoList();
    return { sum, notes };
  }
  async function loadInsights(force) {
    const cached = (await readJsonByName("insights.json", null)).data;
    if (!force && cached && cached.generated_at && Date.now() - new Date(cached.generated_at) < 3600e3 && Array.isArray(cached.videos)) {
      renderInsights(cached.videos, cached.generated_at); return;
    }
    $("insightMeta").textContent = "Reading your videos from YouTube…";
    const videos = await fetchChannelVideos();
    const at = new Date().toISOString();
    const { sum, notes } = renderInsights(videos, at);
    await writeJsonByName("insights.json", { generated_at: at, source: "dashboard", videos, summary: sum, findings: notes });
  }

  let liveBusy = null;
  function loadLive() { if (!liveBusy) liveBusy = loadLiveNow().finally(() => { liveBusy = null; }); return liveBusy; }
  async function loadLiveNow() {
    loadInsights(false).catch((e) => { $("insightMeta").textContent = "Could not read your videos: " + e.message; });
    const ch = await loadStats();
    $("liveAt").textContent = "Updated just now";
    $("liveAt").dataset.at = new Date().toISOString();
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
      const card = el("li");
      const who = el("div", "", "item"); who.appendChild(el("div", s.authorDisplayName, "title"));
      if (s.publishedAt) who.appendChild(el("span", ago(s.publishedAt), "sub"));
      card.appendChild(who);
      card.appendChild(el("div", (s.textDisplay || "").replace(/<[^>]+>/g, "")));
      const own = s.authorChannelId && s.authorChannelId.value === ch.id;
      if (own) { card.appendChild(el("span", "Your comment", "chip")); box.appendChild(card); continue; }
      const done = replied[id] || t.snippet.totalReplyCount > 0;
      if (done) { card.appendChild(el("span", "Replied", "chip ok")); box.appendChild(card); continue; }
      const draft = drafts[id] || draftReply(s);
      if (settings.replies === "automatic") {
        try { await postReply(id, draft); replied[id] = new Date().toISOString(); card.appendChild(el("span", "Auto-replied", "chip ok")); }
        catch (e) { card.appendChild(el("span", "Reply failed: " + e.message, "chip bad")); }
      } else {
        const ta = el("textarea"); ta.value = draft; ta.style.marginTop = "8px"; card.appendChild(ta);
        const b = el("button", "Post reply", "primary");
        b.onclick = guard(async () => { await postReply(id, ta.value.trim()); replied[id] = new Date().toISOString(); await writeJsonByName("replied.json", replied); msg("Reply posted"); loadLive(); });
        card.appendChild(b);
      }
      box.appendChild(card);
    }
    if (settings.replies === "automatic") await writeJsonByName("replied.json", replied);
  }

  // ---------- SETTINGS
  const DEFAULTS = { replies: "default", delete: "default", voice: "record", poll_minutes: 5,
    reminder_slot: "10:00", reminder_hours_before: 5, owner_email: "", run_from: 6, run_to: 22, run_weekdays_only: false,
    default_format: "short", visual_mode: "graphics", short_max_s: 60, publish_time: "19:30", category_id: "28", default_tags: "", description_footer: "" };
  const NUMERIC = new Set(["poll_minutes", "reminder_hours_before", "run_from", "run_to", "short_max_s"]);
  function fillHours() {
    ["sFrom", "sTo"].forEach((id) => {
      const sel = $(id); if (sel.options.length) return;
      for (let h = 6; h <= 22; h++) { const o = el("option", `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "am" : "pm"}`); o.value = String(h); sel.appendChild(o); }
    });
  }
  async function loadSettings() {
    const s = await readJsonByName("settings.json", {});
    settings = Object.assign({}, DEFAULTS, s.data || {});
    delete $("sSave").dataset.dirty;
    if (settings.voice === "browser") settings.voice = "auto";
    document.querySelectorAll("[data-setting]").forEach((box) => {
      const key = box.dataset.setting;
      box.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(String(settings[key]) === b.dataset.v)));
      wireSeg(box);
    });
    fillHours();
    document.querySelectorAll("[data-setting-input]").forEach((inp) => { inp.value = settings[inp.dataset.settingInput] == null ? "" : String(settings[inp.dataset.settingInput]); });
    await loadGeminiStatus();
  }
  async function loadGeminiStatus() {
    const has = (await findInFolder("gemini_key.json", C.ROOT_FOLDER_ID)).length > 0;
    $("gemStatus").textContent = has ? "A key is saved. Ask Gemini is ready to use." : "No key saved yet. Paste one below to turn Gemini on.";
  }
  async function saveGeminiKey() {
    const key = $("gemKey").value.trim();
    if (key.length < 20) return msg("That doesn't look like a Gemini key. Paste the whole key.");
    await writeJsonByName("gemini_key.json", { key });
    $("gemKey").value = ""; await loadGeminiStatus(); msg("Gemini key saved");
  }
  async function saveSettings() {
    const next = {};
    document.querySelectorAll("[data-setting]").forEach((box) => {
      const b = box.querySelector('[aria-pressed="true"]'); const k = box.dataset.setting;
      const v = b ? b.dataset.v : String(DEFAULTS[k]);
      next[k] = NUMERIC.has(k) ? Number(v) : k === "run_weekdays_only" ? v === "true" : v;
    });
    document.querySelectorAll("[data-setting-input]").forEach((inp) => {
      const k = inp.dataset.settingInput; const v = inp.value.trim();
      next[k] = NUMERIC.has(k) ? Number(v) : v;
    });
    const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!hhmm.test(next.reminder_slot)) return msg("Choose the video time for reminders.");
    if (!hhmm.test(next.publish_time)) return msg("Choose your usual publish time.");
    if (!(next.reminder_hours_before >= 1 && next.reminder_hours_before <= 24)) return msg("Reminder hours must be from 1 to 24.");
    if (!(Number.isInteger(next.short_max_s) && next.short_max_s >= 20 && next.short_max_s <= 180)) return msg("Longest Short must be from 20 to 180 seconds.");
    if (next.owner_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(next.owner_email)) return msg("That email address doesn't look right.");
    if (!(next.run_from < next.run_to)) return msg("Claude's start hour must be earlier than its end hour.");
    settings = next; await writeJsonByName("settings.json", settings); msg("Settings saved"); schedulePoll();
    delete $("sSave").dataset.dirty;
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
    const run = { home: loadHome, plan: loadRows, videos: () => window.StudioPublish.render(), channel: loadLive, settings: () => Promise.all([loadSettings(), loadRules()]) };
    const sec = document.querySelector(`[data-page="${next}"]`);
    const stale = sec.querySelector(":scope > .page-error"); if (stale) stale.remove();
    sec.dataset.state = "loading"; $("app").setAttribute("aria-busy", "true");
    Promise.resolve().then(run[next]).then(() => { if (page === next) sec.dataset.state = "ready"; }).catch((e) => {
      sec.dataset.state = "error";
      const box = el("div", null, "page-error"); box.setAttribute("role", "alert");
      box.appendChild(el("p", "This page could not load. " + (e.message || "")));
      const retry = el("button", "Try again"); retry.onclick = () => show(next); box.appendChild(retry);
      sec.prepend(box);
    }).finally(() => { if (page === next) $("app").removeAttribute("aria-busy"); });
    window.scrollTo({ top: 0 });
  }
  async function onSignedIn() {
    setBoot("signedin"); $("app").hidden = false; $("tabs").hidden = false; $("signout").hidden = false;
    try {
      const me = await api(`${DRIVE}/about?fields=user(displayName,emailAddress)`);
      $("who").textContent = me.user.displayName || me.user.emailAddress || "Signed in";
      if (me.user.emailAddress) store(HINT_KEY, me.user.emailAddress);
      await loadFolders(); await loadSettings(); schedulePoll(); show(page);
    } catch (e) { msg(e.message, "error"); }
  }

  window.Studio = {
    api, msg, el, fmtT, empty, guard, SIZES, token: () => token, folders: () => folders, settings: () => settings,
    readJsonByName, writeJsonByName, uploadNew, findInFolder, ensureFolder, fileBlob, openPlayer, archiveSweep, trashVideo, gemini,
    DRIVE, UPLOAD,
  };

  $("toast").onclick = () => { $("toast").hidden = true; };      // tap to dismiss
  $("signin").onclick = signIn;
  $("signout").onclick = signOut;
  wireSeg($("reqKind")); wireSeg($("fRating"));
  $("reqSuggest").onchange = pickSuggestion;
  wireSeg($("askTask"));
  $("askSend").onclick = guard(askGemini);
  $("rulesSave").onclick = guard(saveRules);
  $("reqSend").onclick = guard(sendRequest);
  $("newRow").onclick = () => editRow(null);
  $("cCancel").onclick = () => ($("rowEditor").hidden = true);
  $("cSave").onclick = guard(saveRow);
  $("dayClose").onclick = () => ($("dayPanel").hidden = true);
  $("dayUpload").onchange = guard((e) => uploadDayFiles(Array.from(e.target.files)));
  $("recStart").onclick = guard(recStart);
  $("dayVoice").querySelectorAll("button").forEach((b) => (b.onclick = guard(() => setDayVoice(b.dataset.v))));
  $("dayVisuals").querySelectorAll("button").forEach((b) => (b.onclick = guard(() => setDayVisuals(b.dataset.v))));
  $("recStop").onclick = guard(recStop);
  $("playerClose").onclick = () => { $("playerCard").hidden = true; $("player").pause(); };
  $("fSave").onclick = guard(saveFeedback);
  $("refreshLive").onclick = guard(async () => { await loadInsights(true); await loadLive(); });
  document.querySelectorAll("#videoSort button").forEach((b) => (b.onclick = () => { insightSort = b.dataset.v; document.querySelectorAll("#videoSort button").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); renderVideoList(); }));
  $("sSave").onclick = guard(saveSettings);
  // Unsaved changes: the Save button follows you down the page only while something has changed
  const settingsPage = document.querySelector('[data-page="settings"]');
  const markDirty = (e) => { if (e.target.closest("[data-setting],[data-setting-input]")) $("sSave").dataset.dirty = "1"; };
  settingsPage.addEventListener("input", markDirty); settingsPage.addEventListener("click", markDirty);
  setInterval(() => { const a = $("liveAt").dataset.at; if (a) $("liveAt").textContent = "Updated " + ago(a); }, 30e3);
  $("gemSave").onclick = guard(saveGeminiKey);
  document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => show(b.dataset.tab)));
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  initAuth();
})();
