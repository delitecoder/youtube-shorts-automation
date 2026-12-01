// Installable shell plus a video streamer. Never caches Google API responses, so the dashboard always shows live data.
// /drive-stream/<fileId> plays a Drive video without downloading all of it first: the page sends its sign-in token here
// (kept in memory only) and this worker answers the browser's Range requests from Drive in chunks. It builds the
// Content-Range header itself from the file size, because a cross-origin response does not always expose Drive's.
let TOKEN = "", BASE = "https://www.googleapis.com/drive/v3";
const CHUNK = 4 * 1024 * 1024, sizes = new Map();
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "token") { TOKEN = String(e.data.token || ""); if (e.data.base) BASE = String(e.data.base); }
});
async function fileSize(id) {
  if (sizes.has(id)) return sizes.get(id);
  const r = await fetch(`${BASE}/files/${id}?fields=size`, { headers: { Authorization: "Bearer " + TOKEN } });
  if (!r.ok) throw new Error("meta " + r.status);
  const n = Number((await r.json()).size);
  if (!(n > 0)) throw new Error("no size");
  sizes.set(id, n); return n;
}
async function stream(request, id) {
  if (!TOKEN) return new Response("Sign in again", { status: 401 });
  try {
    const size = await fileSize(id);
    const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("Range") || "");
    let start = 0, end = size - 1, partial = false;
    if (m) { partial = true; start = m[1] === "" ? Math.max(0, size - Number(m[2])) : Number(m[1]); end = m[1] !== "" && m[2] !== "" ? Number(m[2]) : size - 1; }
    end = Math.min(end, size - 1, start + CHUNK - 1);
    if (start > end) return new Response("", { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    const r = await fetch(`${BASE}/files/${id}?alt=media`, { headers: { Authorization: "Bearer " + TOKEN, Range: `bytes=${start}-${end}` } });
    if (!r.ok) return new Response("Drive said " + r.status, { status: r.status });
    const h = { "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Content-Length": String(end - start + 1) };
    if (partial) h["Content-Range"] = `bytes ${start}-${end}/${size}`;
    return new Response(r.body, { status: partial ? 206 : 200, headers: h });
  } catch (err) { return new Response("Could not stream: " + err.message, { status: 502 }); }
}
self.addEventListener("fetch", (e) => {
  const m = new URL(e.request.url).pathname.match(/\/drive-stream\/([A-Za-z0-9_-]{10,80})$/);
  if (m) e.respondWith(stream(e.request, m[1]));
});
if (typeof module !== "undefined") module.exports = { stream, _set: (t, b) => { TOKEN = t; if (b) BASE = b; sizes.clear(); } };
