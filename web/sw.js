// Installable shell plus a video streamer. Never caches Google API responses, so the dashboard always shows live data.
// /drive-stream/<fileId> plays a Drive video without downloading all of it first: the page sends its sign-in token here
// (kept in memory only) and this worker passes the browser's Range requests on to Drive, so playback starts at once and seeking works.
let TOKEN = "";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("message", (e) => { if (e.data && e.data.type === "token") TOKEN = String(e.data.token || ""); });
self.addEventListener("fetch", (e) => {
  const m = new URL(e.request.url).pathname.match(/\/drive-stream\/([A-Za-z0-9_-]{10,80})$/);
  if (!m) return;
  e.respondWith((async () => {
    if (!TOKEN) return new Response("Sign in again", { status: 401 });
    const headers = { Authorization: "Bearer " + TOKEN };
    const range = e.request.headers.get("Range"); if (range) headers.Range = range;
    const r = await fetch(`https://www.googleapis.com/drive/v3/files/${m[1]}?alt=media`, { headers });
    const h = new Headers();
    h.set("Content-Type", "video/mp4"); h.set("Accept-Ranges", "bytes");
    for (const k of ["Content-Length", "Content-Range"]) if (r.headers.get(k)) h.set(k, r.headers.get(k));
    return new Response(r.body, { status: r.status, headers: h });
  })());
});
