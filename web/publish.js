/* Publish queue screen. Mirrors src/studio/content/publish_queue.py. Uses window.Studio from app.js.
 * Flow: draft -> ready -> publish_requested (owner clicks Publish) -> uploaded.
 * Upload = YouTube resumable upload with status private + publishAt (YouTube publishes at that time).
 * A failed upload ends in needs_manual_review and is never retried automatically (rules.md section 6).
 */
(function () {
  "use strict";
  const S = () => window.Studio;
  const $ = (id) => document.getElementById(id);
  const UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
  const TITLE_MAX = 100, TAGS_MAX_CHARS = 500;
  const STATES = { draft: "Draft", ready: "Ready", publish_requested: "Publish requested", uploaded: "Uploaded", needs_manual_review: "Needs review" };
  const EDITABLE = new Set(["draft", "ready", "publish_requested"]);

  // ---------- pure rules (same as publish_queue.py)
  function problemsToReady(it) {
    const p = [];
    if (!it.title || !it.title.trim()) p.push("title is empty");
    if (it.title && it.title.length > TITLE_MAX) p.push(`title over ${TITLE_MAX} characters`);
    if (!it.thumbnail_id) p.push("thumbnail is missing");
    return p;
  }
  function problemsToPublish(it, now) {
    const p = problemsToReady(it);
    if (it.state !== "ready") p.push(`video must be Ready (is ${STATES[it.state] || it.state})`);
    if (!it.publish_at) p.push("choose a schedule time");
    else if (new Date(it.publish_at) <= now) p.push("scheduled time is in the past");
    if (it.tags && it.tags.join(",").length > TAGS_MAX_CHARS) p.push(`tags exceed ${TAGS_MAX_CHARS} characters`);
    return p;
  }

  // ---------- queue state in Drive queue.json
  async function loadQueue() {
    const q = await S().readJsonByName("queue.json", { items: {} });
    return { id: q.id, items: (q.data && q.data.items) || {} };
  }
  async function saveQueue(items) {
    await S().writeJsonByName("queue.json", { items, saved_at: new Date().toISOString() });
  }

  async function listVideos() {
    const q = `'${S().folders().videos}' in parents and trashed=false and mimeType contains 'video/'`;
    const d = await S().api(`${S().DRIVE}/files?q=${encodeURIComponent(q)}&fields=files(id,name,size,createdTime)&orderBy=createdTime desc&pageSize=100`);
    return d.files || [];
  }

  function field(labelText, node) {
    const wrap = S().el("div", "", "");
    wrap.appendChild(S().el("label", labelText));
    wrap.appendChild(node);
    return wrap;
  }

  // One render at a time. Calls that arrive while one runs are folded into a single follow-up, and while a
  // multi-step action (publish, delete) holds the list, renders wait until it finishes. The new list is built
  // off-screen and swapped in at once, keeping the scroll position, so the page never flashes or jumps.
  let rendering = null, again = false, hold = 0;
  function render() {
    if (hold > 0) { again = true; return Promise.resolve(); }
    if (rendering) { again = true; return rendering; }
    rendering = renderNow().finally(() => { rendering = null; if (again && hold === 0) { again = false; return render(); } });
    return rendering;
  }
  async function holding(fn) {                       // run fn with renders paused, then render once
    hold++;
    try { return await fn(); } finally { hold--; if (hold === 0) { again = false; await render(); } }
  }
  async function renderNow() {
    const real = $("publishList");
    const box = document.createDocumentFragment();
    const [videos, q] = await Promise.all([listVideos(), loadQueue()]);
    const swap = () => {
      // Keep what the owner was typing in other cards, and where the cursor was, across the rebuild
      const fields = (root) => [...root.querySelectorAll(".sheet[data-id]")].flatMap((c) =>
        [...c.querySelectorAll("[data-f]")].map((x) => [c.dataset.id + "#" + x.dataset.f, x]));   // stable field names
      const before = new Map(fields(real).filter(([, x]) => x._init !== undefined && x.value !== x._init).map(([k, x]) => [k, x]));
      const focus = fields(real).find(([, x]) => x === document.activeElement);
      fields(box).forEach(([, x]) => { x._init = x.value; });
      const y = window.scrollY; real.replaceChildren(box); window.scrollTo({ top: y });
      fields(real).forEach(([k, x]) => {
        const old = before.get(k);
        if (old && old._init === x._init) x.value = old.value;          // only if the saved value did not change meanwhile
        if (focus && focus[0] === k) x.focus({ preventScroll: true });
      });
    };
    const toArchive = await S().archiveSweep(q.items);
    if (toArchive.length) {
      const a = S().el("div", "", "sheet");
      a.appendChild(S().el("h2", "30 days since upload"));
      a.appendChild(S().el("p", "These videos are on YouTube. Remove the Drive copy to save space (it goes to Drive trash for 30 days).", "sub"));
      toArchive.forEach((it) => {
        const r = S().el("div", "", "item"); r.appendChild(S().el("span", it.title || it.name));
        const b = S().el("button", "Move to trash", "quiet");
        b.onclick = () => guard(() => holding(() => S().trashVideo(it, false)));
        r.appendChild(b); a.appendChild(r);
      });
      box.appendChild(a);
    }
    if (!videos.length) { const e = S().el("div", "No videos yet. Claude saves finished videos here for you to review.", "empty"); box.appendChild(e); swap(); return; }
    videos.forEach((v) => {
      const it = q.items[v.id] || { video_id: v.id, name: v.name, title: "", description: "", tags: [], thumbnail_id: "", publish_at: "", state: "draft", history: [] };
      box.appendChild(card(it, q));
    });
    swap();
  }

  function card(it, q) {
    const c = S().el("div", "", "sheet"); c.dataset.id = it.video_id;
    const head = S().el("div", "", "item");
    const nameBox = S().el("div", "", "grow");
    nameBox.appendChild(S().el("div", it.title || "Untitled video", "title"));
    nameBox.appendChild(S().el("div", it.name || it.video_id, "sub"));
    head.appendChild(nameBox);
    const pill = S().el("span", STATES[it.state] || it.state, "chip " + (it.state === "uploaded" ? "ok" : it.state === "needs_manual_review" ? "bad" : ""));
    head.appendChild(pill);
    c.appendChild(head);
    if (it.error) c.appendChild(S().el("div", "Error: " + it.error, "sub"));
    if (it.youtube_id) c.appendChild(S().el("div", "YouTube ID: " + it.youtube_id, "sub"));
    if (it.thumbnail_pending) c.appendChild(S().el("div", "Thumbnail pending: " + (it.thumbnail_error || ""), "chip warn"));

    const editable = !it.state || EDITABLE.has(it.state);
    const title = Object.assign(document.createElement("input"), { value: it.title || "", maxLength: TITLE_MAX, disabled: !editable });
    const desc = Object.assign(document.createElement("textarea"), { value: it.description || "", disabled: !editable });
    const tags = Object.assign(document.createElement("input"), { value: (it.tags || []).join(", "), disabled: !editable });
    const when = Object.assign(document.createElement("input"), { type: "datetime-local", value: toLocalInput(it.publish_at || defaultWhen()), disabled: !editable });
    title.dataset.f = "title"; desc.dataset.f = "desc"; tags.dataset.f = "tags"; when.dataset.f = "when";
    const thumbInput = Object.assign(document.createElement("input"), { type: "file", accept: "image/*", disabled: !editable });
    const gem = S().el("button", "Suggest with Gemini", "wide");
    gem.disabled = !editable;
    gem.onclick = () => guard(async () => {
      gem.textContent = "Asking Gemini…";
      try {
        const txt = await S().gemini("title_description", `Video: ${it.name}\nCurrent title: ${title.value}\nCurrent description: ${desc.value}`);
        const m = txt.match(/TITLE:\s*(.+)/i), d = txt.match(/DESCRIPTION:\s*([\s\S]+)/i);
        if (m) title.value = m[1].trim().slice(0, TITLE_MAX);
        if (d) desc.value = d[1].trim();
        S().msg("Filled in. Review and press Save.");
      } finally { gem.textContent = "Suggest with Gemini"; }
    });
    c.appendChild(gem);
    c.appendChild(field("Title", title));
    c.appendChild(field("Description", desc));
    c.appendChild(field("Tags (comma separated)", tags));
    const whenF = field("Publish at (your time)", when); const whenNote = S().el("div", "", "field-note");
    const showWhen = () => { whenNote.textContent = when.value ? new Date(when.value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) + " IST" : ""; };
    when.addEventListener("input", showWhen); showWhen(); whenF.appendChild(whenNote); c.appendChild(whenF);
    // Thumbnail: label first, then the current picture (9:16 frame) beside the file picker
    const tf = field("Thumbnail " + (it.thumbnail_id ? "(set)" : "(not set)"), thumbInput);
    if (it.thumbnail_id) {                       // fetched with the owner's own token
      const img = S().el("img"); img.alt = "Thumbnail for " + (it.title || it.name); img.className = "thumb " + (/-long-/.test(it.name || "") ? "wide" : "tall");
      thumbURL(it.thumbnail_id).then((u) => { img.src = u; }).catch(() => img.classList.add("missing"));
      const rowT = S().el("div", "", "thumbrow"); rowT.appendChild(img); thumbInput.replaceWith(rowT); rowT.appendChild(thumbInput);
    }
    c.appendChild(tf);
    c.appendChild(thumbMaker(it, editable));

    const row = S().el("div", "", "pub-actions");
    const reason = S().el("div", "", "field-note");
    reason.setAttribute("role", "status");
    // what is on the form now (title, text, tags, schedule, thumbnail file), without saving it yet
    const formItem = async () => {
      const next = Object.assign({}, it, {
        title: title.value.trim(), description: desc.value, tags: tags.value.split(",").map((t) => t.trim()).filter(Boolean),
        publish_at: when.value ? new Date(when.value).toISOString() : "",
      });
      if (thumbInput.files[0]) next.thumbnail_id = await uploadThumb(it.video_id, thumbInput.files[0]);
      return next;
    };
    const save = S().el("button", "Save");
    save.disabled = !editable;
    save.onclick = () => guard(async () => {
      const next = await formItem();
      await put(next, "edited");
      S().msg("Saved");
    });
    const readyBtn = S().el("button", "Mark ready");
    readyBtn.disabled = it.state !== "draft";
    readyBtn.onclick = () => guard(async () => {
      const next = await formItem();
      const probs = problemsToReady(next);
      if (probs.length) { reason.textContent = "Not ready yet: " + probs.join("; "); return S().msg(probs.join("; ")); }
      await put(Object.assign({}, next, { state: "ready" }), "ready");
    });
    const pubBtn = S().el("button", "Publish", "primary wide");
    // Publish works from Draft or Ready: it saves the form, marks the video ready if it can, then asks for confirmation
    pubBtn.disabled = !(it.state === "draft" || it.state === "ready");
    pubBtn.onclick = () => guard(async () => {
      const next = await formItem();
      const ready = Object.assign({}, next, { state: "ready" });
      const probs = problemsToPublish(ready, new Date());
      if (probs.length) { reason.textContent = "Can't publish yet: " + probs.join("; "); return S().msg(probs.join("; ")); }
      reason.textContent = "";
      await holding(async () => { await put(ready, "saved and ready for publish"); await publishSteps(ready); });   // one re-render at the end
    });
    const cancelBtn = S().el("button", "Cancel publish");
    cancelBtn.hidden = it.state !== "publish_requested";
    cancelBtn.onclick = () => guard(async () => put(Object.assign({}, it, { state: "ready" }), "publish cancelled"));
    const retryBtn = S().el("button", "Retry thumbnail", "quiet");
    retryBtn.hidden = !(it.youtube_id && it.thumbnail_pending);
    retryBtn.onclick = () => guard(() => retryThumb(it));
    const prevBtn = S().el("button", "Preview & feedback", "quiet");
    prevBtn.onclick = () => guard(() => S().openPlayer(it));
    const delBtn = S().el("button", "Delete", "quiet danger");
    delBtn.disabled = it.state === "publish_requested";
    delBtn.title = it.state === "publish_requested" ? "Cancel the publish first" : "Move this video to the Drive trash";
    delBtn.onclick = () => guard(async () => {
      const onYT = it.youtube_id ? " The copy already on YouTube is not touched." : "";
      if (!window.confirm(`Delete "${it.title || it.name}" from your Drive videos folder? It goes to the Drive trash and can be restored for 30 days.${onYT}`)) return;
      await holding(() => S().trashVideo(it, false));
    });
    // Save / Mark ready side by side, Publish alone, then the lighter actions; hidden ones take no space
    const pair = S().el("div", "", "pair"); pair.appendChild(save); pair.appendChild(readyBtn);
    const more = S().el("div", "", "item more-actions"); const left = S().el("div", "", "actions");
    [prevBtn, cancelBtn, retryBtn].forEach((b) => left.appendChild(b)); more.appendChild(left); more.appendChild(delBtn);
    [pair, pubBtn, more].forEach((b) => row.appendChild(b));
    c.appendChild(row);
    c.appendChild(reason);
    return c;
  }

  const thumbCache = new Map();                      // thumbnail id -> object URL, so re-renders do not refetch or flash
  function thumbURL(id) {
    if (!thumbCache.has(id)) thumbCache.set(id, fetch(`${S().DRIVE}/files/${id}?alt=media`, { headers: { Authorization: "Bearer " + S().token() } })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error("thumbnail")))).then((b) => URL.createObjectURL(new Blob([b], { type: "image/jpeg" })))
      .catch((e) => { thumbCache.delete(id); throw e; }));
    return thumbCache.get(id);
  }
  async function put(it, note) {
    const q = await loadQueue();
    const history = (it.history || []).concat([`${new Date().toISOString()} ${note}`]);
    q.items[it.video_id] = Object.assign({}, it, { history });
    await saveQueue(q.items);
    await render();
  }

  // One action at a time: the pressed button shows busy, other card actions are ignored until it finishes.
  let acting = false;
  function guard(fn) {
    if (acting) return;
    acting = true;
    const btn = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    if (btn) { btn.setAttribute("aria-busy", "true"); btn.disabled = true; }
    return Promise.resolve().then(fn).catch((e) => S().msg(e.message || String(e), "error"))
      .finally(() => { acting = false; if (btn && btn.isConnected) { btn.removeAttribute("aria-busy"); btn.disabled = false; } });
  }

  // ---------- Publish: the owner's click. Only path that uploads.
  function publish(it) { return holding(() => publishSteps(it)); }
  async function publishSteps(it) {
    const probs = problemsToPublish(it, new Date());
    if (probs.length) return S().msg(probs.join("; "));
    const when = new Date(it.publish_at).toLocaleString();
    if (!window.confirm(`Upload "${it.title}" to YouTube as private and publish it at ${when}?`)) return;
    await put(Object.assign({}, it, { state: "publish_requested" }), "publish requested by owner");
    const current = Object.assign({}, it, { state: "publish_requested" });
    let videoId;
    try {
      videoId = await uploadVideo(current);
    } catch (e) {
      // no automatic retry: the owner decides what to do next (rules.md section 6)
      await put(Object.assign({}, current, { state: "needs_manual_review", error: String(e.message || e).slice(0, 300) }), "upload failed");
      S().msg("Upload failed; marked for manual review. Nothing was retried.");
      return;
    }
    // the video is up; a thumbnail problem must not repeat the video upload
    const thumbErr = await tryThumb(videoId, current.thumbnail_id);
    await put(Object.assign({}, current, { state: "uploaded", youtube_id: videoId, error: "", uploaded_at: new Date().toISOString(),
      thumbnail_pending: !!thumbErr, thumbnail_error: thumbErr }), "uploaded");
    S().msg(thumbErr ? "Video uploaded and scheduled. Thumbnail not set: " + thumbErr
                     : "Uploaded. YouTube will publish at the scheduled time.");
  }

  async function tryThumb(videoId, thumbId) {
    try { await thumbSet(videoId, thumbId); return ""; }
    catch (e) { return thumbnailMessage(e); }
  }

  // YouTube only allows custom thumbnails on channels with phone verification (HTTP 403).
  function thumbnailMessage(e) {
    const text = String(e && e.message || e);
    if (/\b403\b/.test(text)) {
      return "custom thumbnails need phone verification on this YouTube channel. Verify the channel, then press Retry thumbnail.";
    }
    return "thumbnail upload failed (" + text.slice(0, 120) + "). Press Retry thumbnail to try again.";
  }

  async function retryThumb(it) {
    if (!it.youtube_id) return S().msg("Nothing to retry: the video is not uploaded");
    const err = await tryThumb(it.youtube_id, it.thumbnail_id);
    await put(Object.assign({}, it, { thumbnail_pending: !!err, thumbnail_error: err }), err ? "thumbnail retry failed" : "thumbnail set");
    S().msg(err || "Thumbnail set");
  }

  async function uploadVideo(it) {
    const blobRes = await fetch(`${S().DRIVE}/files/${it.video_id}?alt=media`, { headers: { Authorization: "Bearer " + S().token() } });
    if (!blobRes.ok) throw new Error("could not read the video from Drive");
    const blob = await blobRes.blob();
    const meta = {
      snippet: { title: it.title, description: it.description || "", tags: it.tags || [], categoryId: String(it.category_id || (S().settings() || {}).category_id || "28") },
      status: { privacyStatus: "private", publishAt: new Date(it.publish_at).toISOString(), selfDeclaredMadeForKids: false },
    };
    const init = await fetch(UPLOAD_URL, { method: "POST", headers: {
      Authorization: "Bearer " + S().token(), "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": blob.type || "video/mp4", "X-Upload-Content-Length": String(blob.size) },
      body: JSON.stringify(meta) });
    if (!init.ok) throw new Error(`YouTube upload start failed: ${init.status}`);
    const loc = init.headers.get("Location");
    if (!loc) throw new Error("YouTube did not return an upload location");
    const done = await fetch(loc, { method: "PUT", headers: { Authorization: "Bearer " + S().token() }, body: blob });
    if (!done.ok) throw new Error(`YouTube upload failed: ${done.status}`);
    const j = await done.json();
    return j.id;
  }

  async function thumbSet(videoId, thumbId) {
    if (!thumbId) return;
    const blobRes = await fetch(`${S().DRIVE}/files/${thumbId}?alt=media`, { headers: { Authorization: "Bearer " + S().token() } });
    const blob = await blobRes.blob();
    const r = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`,
      { method: "POST", headers: { Authorization: "Bearer " + S().token(), "Content-Type": blob.type || "image/png" }, body: blob });
    if (!r.ok) throw new Error(`thumbnail upload failed: ${r.status}`);
  }

  // Thumbnail maker: your picture + 1 to 3 title words, drawn on a canvas in the browser, saved as a JPEG to Drive.
  function thumbMaker(it, editable) {
    const det = S().el("details", "", "more");
    det.appendChild(S().el("summary", "Make a thumbnail with title words"));
    const fmt = /-long-/.test(it.name || "") ? "long" : "short";
    const [W, H] = S().SIZES[fmt].thumbnail;
    const pic = Object.assign(document.createElement("input"), { type: "file", accept: "image/*", disabled: !editable });
    const words = Object.assign(document.createElement("input"), { value: String(it.title || "").split(/\s+/).slice(0, 3).join(" ").toUpperCase(), maxLength: 40, disabled: !editable });
    words.dataset.f = "words";
    const pos = S().el("div", "", "seg"); pos.setAttribute("role", "group"); pos.setAttribute("aria-label", "Where the words go");
    let where = "top";
    ["top", "middle", "bottom"].forEach((p) => { const b = S().el("button", p[0].toUpperCase() + p.slice(1)); b.setAttribute("aria-pressed", String(p === where));
      b.onclick = () => { where = p; pos.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); draw(); }; pos.appendChild(b); });
    // Fit (default): the whole picture, never cropped, with a soft blurred copy filling the spare space.
    // Fill: covers the frame edge to edge and crops whatever sticks out.
    const fitSeg = S().el("div", "", "seg"); fitSeg.setAttribute("role", "group"); fitSeg.setAttribute("aria-label", "How the picture fits");
    let fit = "fit";
    [["fit", "Whole picture"], ["fill", "Fill (crops edges)"]].forEach(([v, t]) => { const b = S().el("button", t); b.dataset.v = v; b.setAttribute("aria-pressed", String(v === fit));
      b.onclick = () => { fit = v; fitSeg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); draw(); }; fitSeg.appendChild(b); });
    const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H; canvas.className = "thumbcanvas"; canvas.hidden = true;
    let img = null;
    function draw() {
      if (!img) return; canvas.hidden = false;
      const g = canvas.getContext("2d");
      const cover = Math.max(W / img.width, H / img.height), cw = img.width * cover, ch = img.height * cover;
      g.clearRect(0, 0, W, H);
      if (fit === "fill") g.drawImage(img, (W - cw) / 2, (H - ch) / 2, cw, ch);
      else {
        if ("filter" in g) { g.save(); g.filter = "blur(28px) brightness(0.7)"; g.drawImage(img, (W - cw) / 2 - 40, (H - ch) / 2 - 40, cw + 80, ch + 80); g.restore(); }
        else {                                     // Safari before 18 has no canvas filter: downscale, then upscale = soft blur
          const sm = document.createElement("canvas"); sm.width = Math.max(1, Math.round(W / 16)); sm.height = Math.max(1, Math.round(H / 16));
          sm.getContext("2d").drawImage(img, (sm.width - cw / 16) / 2, (sm.height - ch / 16) / 2, cw / 16, ch / 16);
          g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high"; g.drawImage(sm, 0, 0, W, H);
          g.fillStyle = "rgba(0,0,0,.3)"; g.fillRect(0, 0, W, H);
        }
        const r = Math.min(W / img.width, H / img.height), dw = img.width * r, dh = img.height * r;
        g.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
      }
      const text = words.value.trim().toUpperCase(); if (!text) return;
      let size = Math.min(W * 0.17, H * 0.14), lines = [];
      for (;;) {                                     // wrap to 86% of the width, shrink until it fits
        g.font = `800 ${size}px Poppins, system-ui, sans-serif`; lines = []; let cur = "";
        for (const wd of text.split(/\s+/)) { const t = cur ? cur + " " + wd : wd; if (g.measureText(t).width > W * 0.86 && cur) { lines.push(cur); cur = wd; } else cur = t; }
        lines.push(cur);
        if (lines.every((l) => g.measureText(l).width <= W * 0.9) || size < 24) break; size *= 0.92;
      }
      g.textAlign = "center"; g.textBaseline = "middle"; g.lineJoin = "round"; g.lineWidth = size * 0.2; g.strokeStyle = "#101426"; g.fillStyle = "#ffffff";
      const lh = size * 1.08, total = lh * lines.length, cy = where === "top" ? H * 0.2 : where === "middle" ? H * 0.5 : H * 0.8;
      lines.forEach((l, i) => { const y = cy - total / 2 + lh * (i + 0.5); g.strokeText(l, W / 2, y); g.fillText(l, W / 2, y); });
    }
    pic.onchange = () => { const f = pic.files[0]; if (!f) return; const im = new Image(); im.onload = () => { img = im; draw(); }; im.src = URL.createObjectURL(f); };
    words.oninput = draw;
    const save = S().el("button", "Save this thumbnail", "wide"); save.disabled = !editable;
    save.onclick = () => guard(async () => {
      if (!img) return S().msg("Choose your picture first.");
      let blob = null;
      for (const q of [0.92, 0.85, 0.75, 0.65]) { blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", q)); if (blob && blob.size < 1.9e6) break; }
      const file = new File([blob], `thumbnail-${Date.now()}.jpg`, { type: "image/jpeg" });
      const id = await uploadThumb(it.video_id, file);
      await put(Object.assign({}, it, { thumbnail_id: id }), "thumbnail made");
      S().msg("Thumbnail saved.");
    });
    det.appendChild(field("Your picture (" + W + " by " + H + " works best)", pic));
    det.appendChild(field("Title words (1 to 3)", words));
    det.appendChild(field("Where the words go", pos));
    det.appendChild(field("Picture", fitSeg));
    det.appendChild(canvas); det.appendChild(save);
    return det;
  }

  async function uploadThumb(videoId, file) {
    const thumbs = await S().ensureFolder("thumbnails", S().folders().root);
    const f = await S().uploadNew(`thumb-${videoId}-${Date.now()}-${file.name}`, thumbs, file.type || "image/png", file);
    return f.id;
  }

  // The owner's usual publish time (India time), on the next day it has not passed yet.
  function defaultWhen() {
    const hhmm = ((S().settings() || {}).publish_time || "19:30").split(":");
    const ist = new Date(Date.now() + 5.5 * 3600e3);
    let d = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), Number(hhmm[0]), Number(hhmm[1]));
    if (d - 5.5 * 3600e3 <= Date.now()) d += 864e5;
    return new Date(d - 5.5 * 3600e3).toISOString();
  }

  function toLocalInput(iso) {
    if (!iso) return "";
    const d = new Date(iso); const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  window.StudioPublish = { render, problemsToReady, problemsToPublish };
})();
