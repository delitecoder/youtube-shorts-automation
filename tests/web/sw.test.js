// The video streamer: answers Range requests with correct 206 headers built from the file size, in chunks.
global.self = { addEventListener() {} };
const sw = require("../../web/sw.js");
const results = []; const check = (n, ok) => results.push({ name: n, ok: !!ok });
const SIZE = 10 * 1024 * 1024, calls = [];
global.fetch = async (url, init) => {
  calls.push({ url, range: (init.headers || {}).Range });
  if (url.includes("fields=size")) return new Response(JSON.stringify({ size: String(SIZE) }), { status: 200 });
  return new Response(new Uint8Array(10), { status: 206 });
};
(async () => {
  sw._set("tok", "https://drive.test/v3");
  let r = await sw.stream(new Request("http://x/drive-stream/abcdefghij1", { headers: { Range: "bytes=0-" } }), "abcdefghij1");
  check("an open range gets a 206 chunk with Content-Range built from the size", r.status === 206 && r.headers.get("Content-Range") === `bytes 0-${4 * 1024 * 1024 - 1}/${SIZE}` && r.headers.get("Content-Type") === "video/mp4");
  r = await sw.stream(new Request("http://x/drive-stream/abcdefghij1", { headers: { Range: "bytes=9000000-" } }), "abcdefghij1");
  check("the last chunk ends at the file size", r.headers.get("Content-Range") === `bytes 9000000-${SIZE - 1}/${SIZE}`);
  check("Drive is asked for exactly that range with the token", calls.at(-1).range === `bytes=9000000-${SIZE - 1}`);
  r = await sw.stream(new Request("http://x/drive-stream/abcdefghij1", { headers: { Range: "bytes=99999999-" } }), "abcdefghij1");
  check("a range past the end is refused with 416", r.status === 416);
  sw._set("", "https://drive.test/v3");
  r = await sw.stream(new Request("http://x/drive-stream/abcdefghij1"), "abcdefghij1");
  check("without a sign-in it says so (401)", r.status === 401);
  const failed = results.filter((x) => !x.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed }));
  process.exit(failed.length ? 1 : 0);
})();
